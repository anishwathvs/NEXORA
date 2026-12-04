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
///   Registered ──activate──► Active ──trigger──► Triggered ──(EscrowManager release)──► Executed
///        │                     │                     │
///        └──cancel─────────────┴──► Cancelled        └──(window elapsed) expire──► Expired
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

    /// @notice Registers a commitment owned by the caller.
    /// @return commitmentId The new commitment's id (starting at 1).
    function register(RegisterParams calldata p) external whenNotPaused returns (uint256 commitmentId) {
        _validate(p);
        uint256 existing = commitmentIdOf[msg.sender][p.offchainId];
        if (existing != 0) revert DuplicateRegistration(msg.sender, p.offchainId, existing);

        commitmentId = ++commitmentCount;
        Commitment storage c = _commitments[commitmentId];
        c.owner = msg.sender;
        c.settlementWindow = p.settlementWindow;
        c.requiredApprovals = p.requiredApprovals;
        c.status = Status.Registered;
        c.token = p.token;
        c.recipient = p.recipient;
        c.registeredAt = uint64(block.timestamp);
        c.amount = p.amount;
        c.parentId = p.parentId;
        c.offchainId = p.offchainId;
        c.sponsorProjectId = p.sponsorProjectId;
        c.upstreamProjectId = p.upstreamProjectId;
        c.downstreamProjectId = p.downstreamProjectId;

        address[] storage approvers = _approvers[commitmentId];
        for (uint256 i = 0; i < p.approvers.length; ++i) {
            address a = p.approvers[i];
            if (a == address(0) || a == p.recipient || _isApprover[commitmentId][a]) revert InvalidApprover(a);
            _isApprover[commitmentId][a] = true;
            approvers.push(a);
        }
        commitmentIdOf[msg.sender][p.offchainId] = commitmentId;

        emit CommitmentRegistered(commitmentId, p.offchainId, msg.sender, p.token, p.recipient, p.amount);
        emit CommitmentProjectsLinked(
            commitmentId, p.sponsorProjectId, p.upstreamProjectId, p.downstreamProjectId, p.parentId
        );
        emit CommitmentApprovalRulesSet(commitmentId, p.approvers, p.requiredApprovals, p.settlementWindow);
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

    /// @notice Chain reaction: once the parent commitment has been executed
    ///         on-chain, anyone may trigger this commitment. The trigger
    ///         reference is the parent's execution reference.
    function triggerByParent(uint256 commitmentId) external whenNotPaused {
        Commitment storage c = _get(commitmentId);
        if (c.parentId == 0) revert InvalidParent(0);
        Commitment storage parent = _commitments[c.parentId];
        if (parent.status != Status.Executed) revert ParentNotExecuted(c.parentId);
        _trigger(commitmentId, c, parent.executionRef, TriggerSource.ParentExecuted);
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

    /// @notice Closes a triggered commitment whose settlement window has
    ///         elapsed without execution. Permissionless: expiry is a fact of
    ///         time, not a decision.
    function expire(uint256 commitmentId) external whenNotPaused {
        Commitment storage c = _get(commitmentId);
        _requireStatus(commitmentId, c.status, Status.Triggered);
        if (block.timestamp <= c.expiresAt) revert SettlementWindowOpen(commitmentId, c.expiresAt);
        c.status = Status.Expired;
        emit CommitmentExpired(commitmentId, msg.sender);
    }

    /// @notice Marks a triggered commitment executed. Only the bound
    ///         EscrowManager can call this, from a signature-verified release.
    ///         A commitment can be executed at most once.
    function markExecuted(uint256 commitmentId, bytes32 executionRef) external whenNotPaused {
        if (msg.sender != escrowManager || msg.sender == address(0)) revert NotEscrowManager(msg.sender);
        Commitment storage c = _get(commitmentId);
        _requireStatus(commitmentId, c.status, Status.Triggered);
        if (block.timestamp > c.expiresAt) revert SettlementWindowClosed(commitmentId, c.expiresAt);
        if (executionRef == bytes32(0)) revert InvalidParameter("executionRef");
        c.status = Status.Executed;
        c.executedAt = uint64(block.timestamp);
        c.executionRef = executionRef;
        emit CommitmentExecuted(commitmentId, executionRef, c.executedAt);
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
        if (p.settlementWindow < MIN_SETTLEMENT_WINDOW || p.settlementWindow > MAX_SETTLEMENT_WINDOW) {
            revert InvalidParameter("settlementWindow");
        }
        if (p.approvers.length == 0 || p.approvers.length > MAX_APPROVERS) revert InvalidParameter("approvers");
        if (p.requiredApprovals == 0 || p.requiredApprovals > p.approvers.length) {
            revert InvalidParameter("requiredApprovals");
        }
        if (p.parentId != 0) {
            Commitment storage parent = _commitments[p.parentId];
            // A chain reaction links a parent whose downstream project is this
            // commitment's upstream project.
            if (parent.status == Status.None || parent.downstreamProjectId != p.upstreamProjectId) {
                revert InvalidParent(p.parentId);
            }
        }
    }

    function _trigger(uint256 commitmentId, Commitment storage c, bytes32 triggerRef, TriggerSource source) private {
        _requireStatus(commitmentId, c.status, Status.Active);
        uint64 expiresAt = uint64(block.timestamp) + c.settlementWindow;
        c.status = Status.Triggered;
        c.triggeredAt = uint64(block.timestamp);
        c.expiresAt = expiresAt;
        c.triggerRef = triggerRef;
        emit CommitmentTriggered(commitmentId, triggerRef, source, msg.sender, expiresAt);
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
