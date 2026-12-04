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
///  - Release: the full committed amount goes to the commitment's recipient,
///    once, when the commitment is Triggered, fully funded, inside its
///    settlement window, and a quorum of the commitment's approvers has signed
///    an EIP-712 `ReleaseApproval`. Anyone may submit the signatures; nobody
///    can change where the funds go.
///  - Refund: the full held balance returns to the owner after the commitment
///    is Cancelled or Expired (an elapsed settlement window is expired here
///    automatically).
///
/// There is no function to mark escrow funded or a payout confirmed: both are
/// facts derived from token transfers and verified signatures.
contract EscrowManager is AccessControl, Pausable, ReentrancyGuard, EIP712 {
    using SafeERC20 for IERC20;

    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");

    /// @notice EIP-712 type signed by approvers.
    bytes32 public constant RELEASE_APPROVAL_TYPEHASH = keccak256(
        "ReleaseApproval(uint256 commitmentId,bytes32 migrationRef,address recipient,address token,uint256 amount,uint256 deadline)"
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

    mapping(uint256 commitmentId => EscrowAccount) private _accounts;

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
        address token,
        uint256 amount,
        address[] approvers
    );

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
    error NotFullyFunded(uint256 commitmentId, uint256 held, uint256 required);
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

    constructor(address admin, ICommitmentRegistry registry_) EIP712("NEXORA Escrow", "1") {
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

    /// @notice Pays the committed amount to the recipient, backed by approver
    ///         signatures.
    /// @param migrationRef Off-chain id of the approved migration (bytes32 form).
    /// @param deadline Last timestamp at which the signatures are valid.
    /// @param signers Approvers who signed, in strictly ascending address order.
    /// @param signatures EIP-712 signatures (ECDSA, or ERC-1271 for contract
    ///        wallets), one per signer, same order.
    function release(
        uint256 commitmentId,
        bytes32 migrationRef,
        uint256 deadline,
        address[] calldata signers,
        bytes[] calldata signatures
    ) external nonReentrant whenNotPaused {
        ICommitmentRegistry.Commitment memory c = registry.getCommitment(commitmentId);
        if (c.status != ICommitmentRegistry.Status.Triggered) revert NotTriggered(commitmentId, c.status);
        if (block.timestamp > c.expiresAt) revert SettlementWindowClosed(commitmentId, c.expiresAt);
        if (migrationRef == bytes32(0)) revert InvalidMigrationRef();
        if (block.timestamp > deadline) revert ApprovalExpired(deadline);

        EscrowAccount storage account = _accounts[commitmentId];
        uint256 held = _held(account);
        if (held < c.amount) revert NotFullyFunded(commitmentId, held, c.amount);

        _verifyApprovals(commitmentId, c, migrationRef, deadline, signers, signatures);

        // Effects: account first, then the registry status (which also makes
        // a second release impossible).
        account.released += c.amount;
        registry.markExecuted(commitmentId, migrationRef);

        // Interaction.
        IERC20(c.token).safeTransfer(c.recipient, c.amount);
        emit FundsReleased(commitmentId, migrationRef, c.recipient, c.token, c.amount, signers);
    }

    // ─── Refund ───────────────────────────────────────────────────────────

    /// @notice Returns the held balance to the owner of a cancelled or expired
    ///         commitment. A triggered commitment whose settlement window has
    ///         elapsed is expired first.
    function refund(uint256 commitmentId) external nonReentrant whenNotPaused {
        ICommitmentRegistry.Commitment memory c = registry.getCommitment(commitmentId);
        if (c.owner != msg.sender) revert NotCommitmentOwner(commitmentId, msg.sender);

        RefundReason reason;
        if (c.status == ICommitmentRegistry.Status.Cancelled) {
            reason = RefundReason.Cancelled;
        } else if (c.status == ICommitmentRegistry.Status.Expired) {
            reason = RefundReason.Expired;
        } else if (c.status == ICommitmentRegistry.Status.Triggered && block.timestamp > c.expiresAt) {
            registry.expire(commitmentId);
            reason = RefundReason.Expired;
        } else {
            revert NotRefundable(commitmentId, c.status);
        }

        EscrowAccount storage account = _accounts[commitmentId];
        uint256 amount = _held(account);
        if (amount == 0) revert NothingToRefund(commitmentId);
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
    function isFullyFunded(uint256 commitmentId) external view returns (bool) {
        ICommitmentRegistry.Commitment memory c = registry.getCommitment(commitmentId);
        return _held(_accounts[commitmentId]) >= c.amount;
    }

    /// @notice The EIP-712 digest an approver signs for a release.
    function releaseApprovalDigest(
        uint256 commitmentId,
        bytes32 migrationRef,
        address recipient,
        address token,
        uint256 amount,
        uint256 deadline
    ) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(RELEASE_APPROVAL_TYPEHASH, commitmentId, migrationRef, recipient, token, amount, deadline)
            )
        );
    }

    /// @notice EIP-712 domain separator (name "NEXORA Escrow", version "1").
    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    // ─── Internals ────────────────────────────────────────────────────────

    function _verifyApprovals(
        uint256 commitmentId,
        ICommitmentRegistry.Commitment memory c,
        bytes32 migrationRef,
        uint256 deadline,
        address[] calldata signers,
        bytes[] calldata signatures
    ) private view {
        if (signers.length != signatures.length) revert ApprovalCountMismatch(signers.length, signatures.length);
        if (signers.length < c.requiredApprovals) revert InsufficientApprovals(signers.length, c.requiredApprovals);

        // Recipient, token and amount come from the registry, so a signature
        // only validates for the exact payout the approver saw.
        bytes32 digest = releaseApprovalDigest(commitmentId, migrationRef, c.recipient, c.token, c.amount, deadline);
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

    function _held(EscrowAccount storage account) private view returns (uint256) {
        return account.deposited - account.released - account.refunded;
    }
}
