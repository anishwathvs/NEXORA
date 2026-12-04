// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title NEXORA commitment registry interface
/// @notice The subset of {CommitmentRegistry} used by {EscrowManager}.
interface ICommitmentRegistry {
    /// @dev Lifecycle. `Executed`, `Cancelled` and `Expired` are terminal.
    enum Status {
        None,
        Registered,
        Active,
        Triggered,
        Executed,
        Cancelled,
        Expired
    }

    struct Commitment {
        // slot 0
        address owner;
        uint64 settlementWindow;
        uint8 requiredApprovals;
        Status status;
        // slot 1
        address token;
        uint64 triggeredAt;
        // slot 2
        address recipient;
        uint64 expiresAt;
        // slot 3
        uint64 registeredAt;
        uint64 executedAt;
        // remaining slots
        uint256 amount;
        uint256 parentId;
        bytes32 offchainId;
        bytes32 sponsorProjectId;
        bytes32 upstreamProjectId;
        bytes32 downstreamProjectId;
        bytes32 triggerRef;
        bytes32 executionRef;
    }

    function getCommitment(uint256 commitmentId) external view returns (Commitment memory);

    function isApprover(uint256 commitmentId, address account) external view returns (bool);

    function markExecuted(uint256 commitmentId, bytes32 executionRef) external;

    function expire(uint256 commitmentId) external;
}
