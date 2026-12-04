// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ICommitmentRegistry} from "./interfaces/ICommitmentRegistry.sol";

/// @title NEXORA escrow manager
/// @notice Holds ERC-20 funds for commitments in {CommitmentRegistry} and
///         pays them out or returns them according to fixed rules:
///
///  - Deposit: only the commitment owner, in the commitment's token, while the
///    commitment is Registered, Active or inside its settlement window, and
///    never beyond the committed amount. Only tokens that actually arrive are
///    counted; fee-on-transfer tokens are rejected.
///  - Release (per milestone): a milestone's allocation goes to the
///    commitment's recipient, once, when the milestone is open (commitment
///    Triggered, milestone deadline not passed), the escrow holds at least that
///    allocation, and the milestone's quorum of approvers has signed an EIP-712
///    `ReleaseApproval` binding the commitment, milestone, migration reference,
///    recipient, token, amount and deadline. Anyone may submit the signatures;
///    nobody can change where the funds go. A migration reference pays once.
///  - Refund: after cancellation the whole held balance returns to the owner.
///    After a milestone expires, its unpaid allocation returns to the owner,
///    but never funds still needed by milestones that can still be released
///    (milestones whose deadline passed are expired here automatically).
///
/// Invariant: deposited = released + refunded + held, for every commitment.
///
/// There is no function to mark escrow funded or a payout confirmed: both are
/// facts derived from token transfers and verified signatures.
contract EscrowManager is AccessControl, Pausable, ReentrancyGuard, EIP712 {
    using SafeERC20 for IERC20;

    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");

    /// @notice EIP-712 type signed by approvers.
    bytes32 public constant RELEASE_APPROVAL_TYPEHASH = keccak256(
        "ReleaseApproval(uint256 commitmentId,uint256 milestoneIndex,bytes32 migrationRef,address recipient,address token,uint256 amount,uint256 deadline)"
    );

    enum RefundReason {
        Cancelled,
        Expired
    }

    struct EscrowAccount {
        uint256 deposited;
        uint256 released;
        uint256 refunded;
    }

    ICommitmentRegistry public immutable registry;

    struct MilestoneAccount {
        uint256 released;
        uint256 refunded;
    }

    mapping(uint256 commitmentId => EscrowAccount) private _accounts;
    mapping(uint256 commitmentId => mapping(uint256 milestoneIndex => MilestoneAccount)) private _milestoneAccounts;

    // ─── Events ───────────────────────────────────────────────────────────

    event Deposited(
        uint256 indexed commitmentId,
        address indexed from,
        address indexed token,
        uint256 amount,
        uint256 totalDeposited,
        uint256 heldBalance
    );

    /// @notice Emitted once, when the held balance first reaches the committed amount.
    event EscrowFunded(uint256 indexed commitmentId, address indexed token, uint256 amount);

    event FundsReleased(
        uint256 indexed commitmentId,
        bytes32 indexed migrationRef,
        address indexed recipient,
        uint256 milestoneIndex,
        address token,
        uint256 amount,
        address[] approvers
    );

    /// @notice Part of a refund attributed to one expired milestone.
    event MilestoneRefunded(uint256 indexed commitmentId, uint256 indexed milestoneIndex, uint256 amount);

    event FundsRefunded(
        uint256 indexed commitmentId,
        address indexed owner,
        address indexed token,
        uint256 amount,
        RefundReason reason
    );

    // ─── Errors ───────────────────────────────────────────────────────────

    error ZeroAddress();
    error ZeroAmount();
    error NotCommitmentOwner(uint256 commitmentId, address caller);
    error CommitmentNotOpen(uint256 commitmentId, ICommitmentRegistry.Status status);
    error ExceedsCommitment(uint256 commitmentId, uint256 attempted, uint256 remaining);
    error TransferAmountMismatch(uint256 expected, uint256 received);
    error NotTriggered(uint256 commitmentId, ICommitmentRegistry.Status status);
    error SettlementWindowClosed(uint256 commitmentId, uint64 expiresAt);
    error InsufficientEscrow(uint256 commitmentId, uint256 held, uint256 required);
    error MilestoneNotOpen(uint256 commitmentId, uint256 milestoneIndex, ICommitmentRegistry.MilestoneStatus status);
    error ApprovalExpired(uint256 deadline);
    error InvalidMigrationRef();
    error ApprovalCountMismatch(uint256 signers, uint256 signatures);
    error InsufficientApprovals(uint256 provided, uint256 required);
    error SignersNotSorted(address signer);
    error NotAnApprover(uint256 commitmentId, address signer);
    error InvalidSignature(address signer);
    error NotRefundable(uint256 commitmentId, ICommitmentRegistry.Status status);
    error NothingToRefund(uint256 commitmentId);

    // ─── Setup ────────────────────────────────────────────────────────────

    constructor(address admin, ICommitmentRegistry registry_) EIP712("NEXORA Escrow", "2") {
        if (admin == address(0) || address(registry_) == address(0)) revert ZeroAddress();
        registry = registry_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(PAUSER_ROLE, admin);
    }

    function pause() external onlyRole(PAUSER_ROLE) {
        _pause();
    }

    function unpause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _unpause();
    }

    // ─── Deposits ─────────────────────────────────────────────────────────

    /// @notice Deposits `amount` of the commitment's token from the owner.
    ///         Requires a prior ERC-20 approval for this contract.
    function deposit(uint256 commitmentId, uint256 amount) external nonReentrant whenNotPaused {
        if (amount == 0) revert ZeroAmount();
        ICommitmentRegistry.Commitment memory c = registry.getCommitment(commitmentId);
        if (c.owner != msg.sender) revert NotCommitmentOwner(commitmentId, msg.sender);
        bool open = c.status == ICommitmentRegistry.Status.Registered
            || c.status == ICommitmentRegistry.Status.Active
            || (c.status == ICommitmentRegistry.Status.Triggered && block.timestamp <= c.expiresAt);
        if (!open) revert CommitmentNotOpen(commitmentId, c.status);

        EscrowAccount storage account = _accounts[commitmentId];
        uint256 held = _held(account);
        if (amount > c.amount - held) revert ExceedsCommitment(commitmentId, amount, c.amount - held);

        // Effects before the interaction; the balance check afterwards rejects
        // tokens that deliver less than requested (fee-on-transfer).
        account.deposited += amount;
        uint256 newHeld = held + amount;

        IERC20 token = IERC20(c.token);
        uint256 balanceBefore = token.balanceOf(address(this));
        token.safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = token.balanceOf(address(this)) - balanceBefore;
        if (received != amount) revert TransferAmountMismatch(amount, received);

        emit Deposited(commitmentId, msg.sender, c.token, amount, account.deposited, newHeld);
        if (newHeld == c.amount) emit EscrowFunded(commitmentId, c.token, c.amount);
    }

    // ─── Release ──────────────────────────────────────────────────────────

    /// @notice Pays one milestone's allocation to the recipient, backed by
    ///         signatures of that milestone's approver quorum.
    /// @param milestoneIndex Milestone to settle (0 for a single-milestone commitment).
    /// @param migrationRef Off-chain id of the approved migration (bytes32 form).
    /// @param deadline Last timestamp at which the signatures are valid.
    /// @param signers Approvers who signed, in strictly ascending address order.
    /// @param signatures EIP-712 signatures (ECDSA, or ERC-1271 for contract
    ///        wallets), one per signer, same order.
    function release(
        uint256 commitmentId,
        uint256 milestoneIndex,
        bytes32 migrationRef,
        uint256 deadline,
        address[] calldata signers,
        bytes[] calldata signatures
    ) external nonReentrant whenNotPaused {
        ICommitmentRegistry.Commitment memory c = registry.getCommitment(commitmentId);
        if (c.status != ICommitmentRegistry.Status.Triggered) revert NotTriggered(commitmentId, c.status);
        ICommitmentRegistry.Milestone memory m = registry.getMilestone(commitmentId, milestoneIndex);
        if (m.status != ICommitmentRegistry.MilestoneStatus.Open) {
            revert MilestoneNotOpen(commitmentId, milestoneIndex, m.status);
        }
        if (block.timestamp > m.expiresAt) revert SettlementWindowClosed(commitmentId, m.expiresAt);
        if (migrationRef == bytes32(0)) revert InvalidMigrationRef();
        if (block.timestamp > deadline) revert ApprovalExpired(deadline);

        EscrowAccount storage account = _accounts[commitmentId];
        uint256 held = _held(account);
        if (held < m.amount) revert InsufficientEscrow(commitmentId, held, m.amount);

        _verifyApprovals(commitmentId, milestoneIndex, c, m, migrationRef, deadline, signers, signatures);

        // Effects: accounts first, then the registry (which makes a second
        // release of this milestone or this reference impossible).
        account.released += m.amount;
        _milestoneAccounts[commitmentId][milestoneIndex].released = m.amount;
        registry.markMilestoneReleased(commitmentId, milestoneIndex, migrationRef);

        // Interaction.
        IERC20(c.token).safeTransfer(c.recipient, m.amount);
        emit FundsReleased(commitmentId, migrationRef, c.recipient, milestoneIndex, c.token, m.amount, signers);
    }

    // ─── Refund ───────────────────────────────────────────────────────────

    /// @notice Returns funds to the owner: the whole held balance of a
    ///         cancelled commitment, or the unpaid allocations of expired
    ///         milestones (milestones past their deadline are expired here
    ///         first). Funds still needed by open milestones stay in escrow.
    function refund(uint256 commitmentId) external nonReentrant whenNotPaused {
        ICommitmentRegistry.Commitment memory c = registry.getCommitment(commitmentId);
        if (c.owner != msg.sender) revert NotCommitmentOwner(commitmentId, msg.sender);

        EscrowAccount storage account = _accounts[commitmentId];
        uint256 amount;
        RefundReason reason;
        if (c.status == ICommitmentRegistry.Status.Cancelled) {
            reason = RefundReason.Cancelled;
            amount = _held(account);
            if (amount == 0) revert NothingToRefund(commitmentId);
        } else if (
            c.status == ICommitmentRegistry.Status.Triggered || c.status == ICommitmentRegistry.Status.Executed
                || c.status == ICommitmentRegistry.Status.Expired
        ) {
            reason = RefundReason.Expired;
            if (c.status == ICommitmentRegistry.Status.Triggered) _expireElapsed(commitmentId, c.milestoneCount);
            bool anyExpired;
            (amount, anyExpired) = _refundExpiredMilestones(commitmentId, c.milestoneCount, _held(account));
            // No expired milestone: nothing is refundable in this state (v1 behaviour).
            if (!anyExpired) revert NotRefundable(commitmentId, c.status);
            if (amount == 0) revert NothingToRefund(commitmentId);
        } else {
            revert NotRefundable(commitmentId, c.status);
        }

        account.refunded += amount;
        IERC20(c.token).safeTransfer(c.owner, amount);
        emit FundsRefunded(commitmentId, c.owner, c.token, amount, reason);
    }

    // ─── Views ────────────────────────────────────────────────────────────

    function accountOf(uint256 commitmentId) external view returns (EscrowAccount memory) {
        return _accounts[commitmentId];
    }

    /// @notice Tokens currently held for the commitment.
    function heldBalance(uint256 commitmentId) external view returns (uint256) {
        return _held(_accounts[commitmentId]);
    }

    /// @notice Whether the held balance covers the committed amount.
    /// @notice Released and refunded amounts of one milestone, and how much of
    ///         its allocation is still refundable (expired milestones only).
    function milestoneAccountOf(uint256 commitmentId, uint256 milestoneIndex)
        external
        view
        returns (uint256 released, uint256 refunded, uint256 refundable)
    {
        MilestoneAccount storage a = _milestoneAccounts[commitmentId][milestoneIndex];
        ICommitmentRegistry.Milestone memory m = registry.getMilestone(commitmentId, milestoneIndex);
        released = a.released;
        refunded = a.refunded;
        if (m.status == ICommitmentRegistry.MilestoneStatus.Expired) refundable = m.amount - a.refunded;
    }

    function isFullyFunded(uint256 commitmentId) external view returns (bool) {
        ICommitmentRegistry.Commitment memory c = registry.getCommitment(commitmentId);
        return _held(_accounts[commitmentId]) >= c.amount;
    }

    /// @notice The EIP-712 digest an approver signs for a release.
    function releaseApprovalDigest(
        uint256 commitmentId,
        uint256 milestoneIndex,
        bytes32 migrationRef,
        address recipient,
        address token,
        uint256 amount,
        uint256 deadline
    ) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    RELEASE_APPROVAL_TYPEHASH, commitmentId, milestoneIndex, migrationRef, recipient, token, amount, deadline
                )
            )
        );
    }

    /// @notice EIP-712 domain separator (name "NEXORA Escrow", version "2").
    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    // ─── Internals ────────────────────────────────────────────────────────

    function _verifyApprovals(
        uint256 commitmentId,
        uint256 milestoneIndex,
        ICommitmentRegistry.Commitment memory c,
        ICommitmentRegistry.Milestone memory m,
        bytes32 migrationRef,
        uint256 deadline,
        address[] calldata signers,
        bytes[] calldata signatures
    ) private view {
        if (signers.length != signatures.length) revert ApprovalCountMismatch(signers.length, signatures.length);
        if (signers.length < m.requiredApprovals) revert InsufficientApprovals(signers.length, m.requiredApprovals);

        // Milestone, recipient, token and amount come from the registry, so a
        // signature only validates for the exact payout the approver saw.
        bytes32 digest =
            releaseApprovalDigest(commitmentId, milestoneIndex, migrationRef, c.recipient, c.token, m.amount, deadline);
        address previous = address(0);
        for (uint256 i = 0; i < signers.length; ++i) {
            address signer = signers[i];
            // Strictly ascending order rules out counting a signer twice.
            if (signer <= previous) revert SignersNotSorted(signer);
            previous = signer;
            if (!registry.isApprover(commitmentId, signer)) revert NotAnApprover(commitmentId, signer);
            if (!SignatureChecker.isValidSignatureNow(signer, digest, signatures[i])) revert InvalidSignature(signer);
        }
    }

    /// @dev Expires every open milestone whose deadline has passed.
    function _expireElapsed(uint256 commitmentId, uint256 count) private {
        for (uint256 i = 0; i < count; ++i) {
            ICommitmentRegistry.Milestone memory m = registry.getMilestone(commitmentId, i);
            if (m.status == ICommitmentRegistry.MilestoneStatus.Open && block.timestamp > m.expiresAt) {
                registry.expireMilestone(commitmentId, i);
            }
        }
    }

    /// @dev Attributes a refund to expired milestones in index order. Funds
    ///      reserved for milestones that can still be released (Pending or
    ///      Open) are never refunded.
    function _refundExpiredMilestones(uint256 commitmentId, uint256 count, uint256 held)
        private
        returns (uint256 total, bool anyExpired)
    {
        uint256 reserved;
        for (uint256 i = 0; i < count; ++i) {
            ICommitmentRegistry.Milestone memory m = registry.getMilestone(commitmentId, i);
            if (
                m.status == ICommitmentRegistry.MilestoneStatus.Open
                    || m.status == ICommitmentRegistry.MilestoneStatus.Pending
            ) reserved += m.amount;
        }
        uint256 available = held > reserved ? held - reserved : 0;
        for (uint256 i = 0; i < count; ++i) {
            ICommitmentRegistry.Milestone memory m = registry.getMilestone(commitmentId, i);
            if (m.status != ICommitmentRegistry.MilestoneStatus.Expired) continue;
            anyExpired = true;
            MilestoneAccount storage a = _milestoneAccounts[commitmentId][i];
            uint256 part = m.amount - a.refunded;
            if (part > available) part = available;
            if (part == 0) continue;
            a.refunded += part;
            available -= part;
            total += part;
            emit MilestoneRefunded(commitmentId, i, part);
        }
    }

    function _held(EscrowAccount storage account) private view returns (uint256) {
        return account.deposited - account.released - account.refunded;
    }
}
