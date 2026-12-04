// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ICommitmentRegistry} from "./interfaces/ICommitmentRegistry.sol";

/// @title NEXORA commitment registry
/// @notice On-chain record of NEXORA funding commitments: who funds what, for
///         which dependency, who may approve the payout, and where each
///         commitment is in its lifecycle.
///
/// Lifecycle:
///
///   Registered ──activate──► Active ──trigger──► Triggered ──(every milestone settled)──► Executed | Expired
///        │                     │
///        └──cancel─────────────┴──► Cancelled
///
/// Milestones (v2): a commitment's amount is split into 1–10 milestones, each
/// with its own allocation, settlement window and approval threshold. When the
/// commitment triggers, every milestone opens with its own deadline
/// (trigger time + its window). Each milestone is then released (by the
/// EscrowManager, from approver signatures over that milestone) or expires
/// independently. The commitment is `Executed` once all milestones are settled
/// and at least one was released, `Expired` if none was. `register` creates a
/// single-milestone commitment, which behaves exactly like v1.
///
/// Trust model:
///  - A commitment belongs to the wallet that registered it (`owner`, the
///    sponsor). Only the owner activates or cancels it.
///  - The owner fixes the approver set and quorum at registration. Payout
///    approval is proven by those approvers' EIP-712 signatures, verified by
///    {EscrowManager}; the registry never accepts an approval claim.
///  - A commitment is triggered by its owner, by an account holding
///    `TRIGGER_ROLE` (the NEXORA event oracle reporting an upstream event), or
///    by anyone once its on-chain parent commitment has been executed (chain
///    reaction). Triggering only starts the settlement window; it moves no
///    funds.
///  - Only the EscrowManager, bound once by the admin, can mark a commitment
///    executed, and only while settling it.
contract CommitmentRegistry is ICommitmentRegistry, AccessControl, Pausable {
    // ─── Roles and limits ─────────────────────────────────────────────────

    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");
    bytes32 public constant TRIGGER_ROLE = keccak256("TRIGGER_ROLE");

    uint256 public constant MAX_APPROVERS = 20;
    uint256 public constant MAX_MILESTONES = 10;
    uint64 public constant MIN_SETTLEMENT_WINDOW = 1 days;
    uint64 public constant MAX_SETTLEMENT_WINDOW = 365 days;

    /// @notice How a commitment was triggered.
    enum TriggerSource {
        Owner,
        Oracle,
        ParentExecuted
    }

    struct RegisterParams {
        bytes32 offchainId;
        bytes32 sponsorProjectId;
        bytes32 upstreamProjectId;
        bytes32 downstreamProjectId;
        address token;
        address recipient;
        uint256 amount;
        uint64 settlementWindow;
        uint8 requiredApprovals;
        address[] approvers;
        uint256 parentId;
    }

    struct MilestoneParams {
        uint256 amount;
        uint64 settlementWindow;
        uint8 requiredApprovals;
    }

    // ─── Storage ──────────────────────────────────────────────────────────

    /// @notice The only contract allowed to mark commitments executed.
    address public escrowManager;

    /// @notice Number of registered commitments; ids run from 1 to this value.
    uint256 public commitmentCount;

    mapping(uint256 commitmentId => Commitment) private _commitments;
    mapping(uint256 commitmentId => address[]) private _approvers;
    mapping(uint256 commitmentId => mapping(address account => bool)) private _isApprover;

    /// @notice Commitment id registered by `owner` for an off-chain record id
    ///         (0 if none). One registration per owner and off-chain id.
    mapping(address owner => mapping(bytes32 offchainId => uint256 commitmentId)) public commitmentIdOf;

    mapping(uint256 commitmentId => Milestone[]) private _milestones;

    /// @notice Execution (migration) references already paid, across all
    ///         commitments: one migration can be paid at most once.
    mapping(bytes32 executionRef => bool) public executionRefUsed;

    // ─── Events ───────────────────────────────────────────────────────────

    event EscrowManagerBound(address indexed escrowManager);

    event CommitmentRegistered(
        uint256 indexed commitmentId,
        bytes32 indexed offchainId,
        address indexed owner,
        address token,
        address recipient,
        uint256 amount
    );

    event CommitmentProjectsLinked(
        uint256 indexed commitmentId,
        bytes32 sponsorProjectId,
        bytes32 upstreamProjectId,
        bytes32 downstreamProjectId,
        uint256 parentId
    );

    event CommitmentApprovalRulesSet(
        uint256 indexed commitmentId,
        address[] approvers,
        uint8 requiredApprovals,
        uint64 settlementWindow
    );

    /// @notice The milestone plan, emitted at every registration (one entry
    ///         for a single-milestone commitment).
    event CommitmentMilestonesSet(
        uint256 indexed commitmentId,
        uint256[] amounts,
        uint64[] settlementWindows,
        uint8[] requiredApprovals,
        uint256 parentMilestone
    );

    event MilestoneReleased(uint256 indexed commitmentId, uint256 indexed milestoneIndex, bytes32 indexed executionRef);

    event MilestoneExpired(uint256 indexed commitmentId, uint256 indexed milestoneIndex, address by);

    event CommitmentActivated(uint256 indexed commitmentId, address indexed by);

    event CommitmentTriggered(
        uint256 indexed commitmentId,
        bytes32 indexed triggerRef,
        TriggerSource source,
        address by,
        uint64 expiresAt
    );

    event CommitmentExecuted(uint256 indexed commitmentId, bytes32 indexed executionRef, uint64 executedAt);

    event CommitmentCancelled(uint256 indexed commitmentId, address indexed by);

    event CommitmentExpired(uint256 indexed commitmentId, address indexed by);

    // ─── Errors ───────────────────────────────────────────────────────────

    error ZeroAddress();
    error EscrowManagerAlreadyBound();
    error NotEscrowManager(address caller);
    error UnknownCommitment(uint256 commitmentId);
    error NotCommitmentOwner(uint256 commitmentId, address caller);
    error NotAuthorizedToTrigger(uint256 commitmentId, address caller);
    error InvalidStatus(uint256 commitmentId, Status current);
    error DuplicateRegistration(address owner, bytes32 offchainId, uint256 existingId);
    error InvalidParameter(string name);
    error InvalidApprover(address approver);
    error InvalidParent(uint256 parentId);
    error ParentNotExecuted(uint256 parentId);
    error SettlementWindowClosed(uint256 commitmentId, uint64 expiresAt);
    error SettlementWindowOpen(uint256 commitmentId, uint64 expiresAt);
    error InvalidMilestone(uint256 commitmentId, uint256 milestoneIndex);
    error InvalidMilestoneStatus(uint256 commitmentId, uint256 milestoneIndex, MilestoneStatus current);
    error MilestoneAllocationMismatch(uint256 total, uint256 amount);
    error ExecutionRefAlreadyUsed(bytes32 executionRef);
    error ParentMilestoneNotReleased(uint256 parentId, uint256 milestoneIndex);

    // ─── Setup ────────────────────────────────────────────────────────────

    constructor(address admin) {
        if (admin == address(0)) revert ZeroAddress();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(PAUSER_ROLE, admin);
    }

    /// @notice Binds the EscrowManager. Can be done exactly once, so the admin
    ///         cannot later point the registry at another settler.
    function bindEscrowManager(address manager) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (manager == address(0)) revert ZeroAddress();
        if (escrowManager != address(0)) revert EscrowManagerAlreadyBound();
        escrowManager = manager;
        emit EscrowManagerBound(manager);
    }

    function pause() external onlyRole(PAUSER_ROLE) {
        _pause();
    }

    /// @dev Unpausing is reserved to the admin so a compromised pauser key
    ///      cannot toggle the contract back on.
    function unpause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _unpause();
    }

    // ─── Commitment lifecycle ─────────────────────────────────────────────

    /// @notice Registers a single-milestone commitment owned by the caller
    ///         (the v1 behaviour): one milestone for the whole amount, with
    ///         the commitment's settlement window and approval threshold.
    /// @return commitmentId The new commitment's id (starting at 1).
    function register(RegisterParams calldata p) external whenNotPaused returns (uint256 commitmentId) {
        MilestoneParams[] memory single = new MilestoneParams[](1);
        single[0] = MilestoneParams(p.amount, p.settlementWindow, p.requiredApprovals);
        return _register(p, single, 0);
    }

    /// @notice Registers a commitment split into milestones. The allocations
    ///         must add up to `p.amount`. `p.settlementWindow` and
    ///         `p.requiredApprovals` must be 0: each milestone carries its own.
    /// @param parentMilestone With a parent: 0 to trigger when the parent is
    ///        fully executed, k to trigger when the parent's milestone k-1 is
    ///        released. Must be 0 without a parent.
    function registerWithMilestones(
        RegisterParams calldata p,
        MilestoneParams[] calldata milestones,
        uint256 parentMilestone
    ) external whenNotPaused returns (uint256 commitmentId) {
        if (p.settlementWindow != 0) revert InvalidParameter("settlementWindow");
        if (p.requiredApprovals != 0) revert InvalidParameter("requiredApprovals");
        return _register(p, milestones, parentMilestone);
    }

    function _register(RegisterParams calldata p, MilestoneParams[] memory milestones, uint256 parentMilestone)
        private
        returns (uint256 commitmentId)
    {
        _validate(p);
        (uint64 longestWindow, uint8 highestThreshold) = _validateMilestones(p, milestones);
        if (parentMilestone != 0) {
            if (p.parentId == 0 || parentMilestone > _commitments[p.parentId].milestoneCount) {
                revert InvalidParameter("parentMilestone");
            }
        }
        uint256 existing = commitmentIdOf[msg.sender][p.offchainId];
        if (existing != 0) revert DuplicateRegistration(msg.sender, p.offchainId, existing);

        commitmentId = ++commitmentCount;
        Commitment storage c = _commitments[commitmentId];
        c.owner = msg.sender;
        c.settlementWindow = longestWindow;
        c.requiredApprovals = highestThreshold;
        c.status = Status.Registered;
        c.token = p.token;
        c.recipient = p.recipient;
        c.registeredAt = uint64(block.timestamp);
        c.milestoneCount = uint8(milestones.length);
        c.amount = p.amount;
        c.parentId = p.parentId;
        c.parentMilestone = parentMilestone;
        c.offchainId = p.offchainId;
        c.sponsorProjectId = p.sponsorProjectId;
        c.upstreamProjectId = p.upstreamProjectId;
        c.downstreamProjectId = p.downstreamProjectId;

        _storeApprovers(commitmentId, p);
        commitmentIdOf[msg.sender][p.offchainId] = commitmentId;

        emit CommitmentRegistered(commitmentId, p.offchainId, msg.sender, p.token, p.recipient, p.amount);
        emit CommitmentProjectsLinked(
            commitmentId, p.sponsorProjectId, p.upstreamProjectId, p.downstreamProjectId, p.parentId
        );
        emit CommitmentApprovalRulesSet(commitmentId, p.approvers, highestThreshold, longestWindow);
        _storeMilestones(commitmentId, milestones, parentMilestone);
    }

    function _storeApprovers(uint256 commitmentId, RegisterParams calldata p) private {
        address[] storage approvers = _approvers[commitmentId];
        for (uint256 i = 0; i < p.approvers.length; ++i) {
            address a = p.approvers[i];
            if (a == address(0) || a == p.recipient || _isApprover[commitmentId][a]) revert InvalidApprover(a);
            _isApprover[commitmentId][a] = true;
            approvers.push(a);
        }
    }

    function _storeMilestones(uint256 commitmentId, MilestoneParams[] memory milestones, uint256 parentMilestone)
        private
    {
        Milestone[] storage stored = _milestones[commitmentId];
        uint256[] memory amounts = new uint256[](milestones.length);
        uint64[] memory windows = new uint64[](milestones.length);
        uint8[] memory thresholds = new uint8[](milestones.length);
        for (uint256 i = 0; i < milestones.length; ++i) {
            MilestoneParams memory m = milestones[i];
            stored.push(
                Milestone({
                    amount: m.amount,
                    settlementWindow: m.settlementWindow,
                    expiresAt: 0,
                    settledAt: 0,
                    requiredApprovals: m.requiredApprovals,
                    status: MilestoneStatus.Pending,
                    executionRef: bytes32(0)
                })
            );
            amounts[i] = m.amount;
            windows[i] = m.settlementWindow;
            thresholds[i] = m.requiredApprovals;
        }
        emit CommitmentMilestonesSet(commitmentId, amounts, windows, thresholds, parentMilestone);
    }

    /// @notice Owner makes a registered commitment eligible to trigger.
    function activate(uint256 commitmentId) external whenNotPaused {
        Commitment storage c = _ownedBy(commitmentId, msg.sender);
        _requireStatus(commitmentId, c.status, Status.Registered);
        c.status = Status.Active;
        emit CommitmentActivated(commitmentId, msg.sender);
    }

    /// @notice Records that the commitment's upstream event happened and opens
    ///         the settlement window. Callable by the owner or the event oracle.
    /// @param triggerRef Off-chain id of the triggering event (bytes32 form).
    function trigger(uint256 commitmentId, bytes32 triggerRef) external whenNotPaused {
        Commitment storage c = _get(commitmentId);
        TriggerSource source;
        if (msg.sender == c.owner) source = TriggerSource.Owner;
        else if (hasRole(TRIGGER_ROLE, msg.sender)) source = TriggerSource.Oracle;
        else revert NotAuthorizedToTrigger(commitmentId, msg.sender);
        if (triggerRef == bytes32(0)) revert InvalidParameter("triggerRef");
        _trigger(commitmentId, c, triggerRef, source);
    }

    /// @notice Chain reaction: anyone may trigger this commitment once the
    ///         parent condition holds on-chain: the parent fully executed
    ///         (every milestone released) when `parentMilestone` is 0, or the
    ///         parent's milestone `parentMilestone - 1` released. The trigger
    ///         reference is the corresponding parent execution reference.
    function triggerByParent(uint256 commitmentId) external whenNotPaused {
        Commitment storage c = _get(commitmentId);
        if (c.parentId == 0) revert InvalidParent(0);
        Commitment storage parent = _commitments[c.parentId];
        bytes32 ref;
        if (c.parentMilestone == 0) {
            if (parent.status != Status.Executed || parent.releasedMilestones != parent.milestoneCount) {
                revert ParentNotExecuted(c.parentId);
            }
            ref = parent.executionRef;
        } else {
            Milestone storage pm = _milestones[c.parentId][c.parentMilestone - 1];
            if (pm.status != MilestoneStatus.Released) {
                revert ParentMilestoneNotReleased(c.parentId, c.parentMilestone - 1);
            }
            ref = pm.executionRef;
        }
        _trigger(commitmentId, c, ref, TriggerSource.ParentExecuted);
    }

    /// @notice Owner withdraws a commitment before it triggers. Once
    ///         triggered, downstream work may be under way, so only expiry
    ///         can end it without payout.
    function cancel(uint256 commitmentId) external whenNotPaused {
        Commitment storage c = _ownedBy(commitmentId, msg.sender);
        if (c.status != Status.Registered && c.status != Status.Active) revert InvalidStatus(commitmentId, c.status);
        c.status = Status.Cancelled;
        emit CommitmentCancelled(commitmentId, msg.sender);
    }

    /// @notice Expires one open milestone whose deadline has passed unpaid.
    ///         Permissionless: expiry is a fact of time, not a decision.
    function expireMilestone(uint256 commitmentId, uint256 milestoneIndex) external whenNotPaused {
        Commitment storage c = _get(commitmentId);
        _requireStatus(commitmentId, c.status, Status.Triggered);
        Milestone storage m = _milestone(commitmentId, milestoneIndex);
        if (m.status != MilestoneStatus.Open) revert InvalidMilestoneStatus(commitmentId, milestoneIndex, m.status);
        if (block.timestamp <= m.expiresAt) revert SettlementWindowOpen(commitmentId, m.expiresAt);
        _expireMilestone(commitmentId, c, m, milestoneIndex);
    }

    /// @notice Closes a triggered commitment once every milestone deadline has
    ///         passed: every milestone still open expires. Permissionless.
    function expire(uint256 commitmentId) external whenNotPaused {
        Commitment storage c = _get(commitmentId);
        _requireStatus(commitmentId, c.status, Status.Triggered);
        if (block.timestamp <= c.expiresAt) revert SettlementWindowOpen(commitmentId, c.expiresAt);
        Milestone[] storage ms = _milestones[commitmentId];
        for (uint256 i = 0; i < ms.length; ++i) {
            if (ms[i].status == MilestoneStatus.Open) _expireMilestone(commitmentId, c, ms[i], i);
        }
    }

    /// @notice Records a released milestone. Only the bound EscrowManager can
    ///         call this, from a signature-verified release; a milestone is
    ///         released at most once and an execution reference is used at
    ///         most once across all commitments.
    function markMilestoneReleased(uint256 commitmentId, uint256 milestoneIndex, bytes32 executionRef)
        external
        whenNotPaused
    {
        if (msg.sender != escrowManager || msg.sender == address(0)) revert NotEscrowManager(msg.sender);
        Commitment storage c = _get(commitmentId);
        _requireStatus(commitmentId, c.status, Status.Triggered);
        Milestone storage m = _milestone(commitmentId, milestoneIndex);
        if (m.status != MilestoneStatus.Open) revert InvalidMilestoneStatus(commitmentId, milestoneIndex, m.status);
        if (block.timestamp > m.expiresAt) revert SettlementWindowClosed(commitmentId, m.expiresAt);
        if (executionRef == bytes32(0)) revert InvalidParameter("executionRef");
        if (executionRefUsed[executionRef]) revert ExecutionRefAlreadyUsed(executionRef);

        executionRefUsed[executionRef] = true;
        m.status = MilestoneStatus.Released;
        m.settledAt = uint64(block.timestamp);
        m.executionRef = executionRef;
        c.executionRef = executionRef;
        c.releasedMilestones += 1;
        c.settledMilestones += 1;
        emit MilestoneReleased(commitmentId, milestoneIndex, executionRef);
        _finalizeIfSettled(commitmentId, c);
    }

    // ─── Views ────────────────────────────────────────────────────────────

    function getCommitment(uint256 commitmentId) external view returns (Commitment memory) {
        return _get(commitmentId);
    }

    function statusOf(uint256 commitmentId) external view returns (Status) {
        return _commitments[commitmentId].status;
    }

    function approversOf(uint256 commitmentId) external view returns (address[] memory) {
        _get(commitmentId);
        return _approvers[commitmentId];
    }

    function isApprover(uint256 commitmentId, address account) external view returns (bool) {
        return _isApprover[commitmentId][account];
    }

    function getMilestone(uint256 commitmentId, uint256 milestoneIndex) external view returns (Milestone memory) {
        _get(commitmentId);
        return _milestone(commitmentId, milestoneIndex);
    }

    function milestonesOf(uint256 commitmentId) external view returns (Milestone[] memory) {
        _get(commitmentId);
        return _milestones[commitmentId];
    }

    // ─── Internals ────────────────────────────────────────────────────────

    function _validate(RegisterParams calldata p) private view {
        if (p.offchainId == bytes32(0)) revert InvalidParameter("offchainId");
        if (p.sponsorProjectId == bytes32(0)) revert InvalidParameter("sponsorProjectId");
        if (p.upstreamProjectId == bytes32(0)) revert InvalidParameter("upstreamProjectId");
        if (p.downstreamProjectId == bytes32(0) || p.downstreamProjectId == p.upstreamProjectId) {
            revert InvalidParameter("downstreamProjectId");
        }
        if (p.token == address(0) || p.token.code.length == 0) revert InvalidParameter("token");
        if (p.recipient == address(0)) revert InvalidParameter("recipient");
        if (p.amount == 0) revert InvalidParameter("amount");
        if (p.approvers.length == 0 || p.approvers.length > MAX_APPROVERS) revert InvalidParameter("approvers");
        if (p.parentId != 0) {
            Commitment storage parent = _commitments[p.parentId];
            // A chain reaction links a parent whose downstream project is this
            // commitment's upstream project.
            if (parent.status == Status.None || parent.downstreamProjectId != p.upstreamProjectId) {
                revert InvalidParent(p.parentId);
            }
        }
    }

    /// @dev Checks the milestone plan; returns the longest window and the
    ///      highest threshold (recorded on the commitment for reference).
    function _validateMilestones(RegisterParams calldata p, MilestoneParams[] memory milestones)
        private
        pure
        returns (uint64 longestWindow, uint8 highestThreshold)
    {
        if (milestones.length == 0 || milestones.length > MAX_MILESTONES) revert InvalidParameter("milestones");
        uint256 total;
        for (uint256 i = 0; i < milestones.length; ++i) {
            MilestoneParams memory m = milestones[i];
            if (m.amount == 0) revert InvalidParameter("milestoneAmount");
            if (m.settlementWindow < MIN_SETTLEMENT_WINDOW || m.settlementWindow > MAX_SETTLEMENT_WINDOW) {
                revert InvalidParameter("settlementWindow");
            }
            if (m.requiredApprovals == 0 || m.requiredApprovals > p.approvers.length) {
                revert InvalidParameter("requiredApprovals");
            }
            total += m.amount;
            if (m.settlementWindow > longestWindow) longestWindow = m.settlementWindow;
            if (m.requiredApprovals > highestThreshold) highestThreshold = m.requiredApprovals;
        }
        if (total != p.amount) revert MilestoneAllocationMismatch(total, p.amount);
    }

    /// @dev Triggering opens every milestone with its own deadline.
    function _trigger(uint256 commitmentId, Commitment storage c, bytes32 triggerRef, TriggerSource source) private {
        _requireStatus(commitmentId, c.status, Status.Active);
        uint64 now_ = uint64(block.timestamp);
        uint64 latest = 0;
        Milestone[] storage ms = _milestones[commitmentId];
        for (uint256 i = 0; i < ms.length; ++i) {
            Milestone storage m = ms[i];
            m.status = MilestoneStatus.Open;
            m.expiresAt = now_ + m.settlementWindow;
            if (m.expiresAt > latest) latest = m.expiresAt;
        }
        c.status = Status.Triggered;
        c.triggeredAt = now_;
        c.expiresAt = latest;
        c.triggerRef = triggerRef;
        emit CommitmentTriggered(commitmentId, triggerRef, source, msg.sender, latest);
    }

    function _expireMilestone(uint256 commitmentId, Commitment storage c, Milestone storage m, uint256 milestoneIndex)
        private
    {
        m.status = MilestoneStatus.Expired;
        m.settledAt = uint64(block.timestamp);
        c.settledMilestones += 1;
        emit MilestoneExpired(commitmentId, milestoneIndex, msg.sender);
        _finalizeIfSettled(commitmentId, c);
    }

    /// @dev Once every milestone is settled the commitment is Executed (at
    ///      least one released) or Expired (none released).
    function _finalizeIfSettled(uint256 commitmentId, Commitment storage c) private {
        if (c.settledMilestones != c.milestoneCount) return;
        if (c.releasedMilestones > 0) {
            c.status = Status.Executed;
            c.executedAt = uint64(block.timestamp);
            emit CommitmentExecuted(commitmentId, c.executionRef, c.executedAt);
        } else {
            c.status = Status.Expired;
            emit CommitmentExpired(commitmentId, msg.sender);
        }
    }

    function _milestone(uint256 commitmentId, uint256 milestoneIndex) private view returns (Milestone storage) {
        Milestone[] storage ms = _milestones[commitmentId];
        if (milestoneIndex >= ms.length) revert InvalidMilestone(commitmentId, milestoneIndex);
        return ms[milestoneIndex];
    }

    function _get(uint256 commitmentId) private view returns (Commitment storage c) {
        c = _commitments[commitmentId];
        if (c.status == Status.None) revert UnknownCommitment(commitmentId);
    }

    function _ownedBy(uint256 commitmentId, address caller) private view returns (Commitment storage c) {
        c = _get(commitmentId);
        if (c.owner != caller) revert NotCommitmentOwner(commitmentId, caller);
    }

    function _requireStatus(uint256 commitmentId, Status current, Status expected) private pure {
        if (current != expected) revert InvalidStatus(commitmentId, current);
    }
}
