// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title NEXORA commitment registry interface
/// @notice The subset of {CommitmentRegistry} used by {EscrowManager}.
interface ICommitmentRegistry {
    /// @dev Commitment lifecycle. `Executed`, `Cancelled` and `Expired` are
    ///      terminal. A triggered commitment becomes `Executed` once every
    ///      milestone is settled and at least one was released, or `Expired`
    ///      once every milestone expired unpaid.
    enum Status {
        None,
        Registered,
        Active,
        Triggered,
        Executed,
        Cancelled,
        Expired
    }

    /// @dev Milestone lifecycle. `Pending` until the commitment triggers, then
    ///      `Open` until its own deadline; `Released` and `Expired` are terminal.
    enum MilestoneStatus {
        None,
        Pending,
        Open,
        Released,
        Expired
    }

    struct Commitment {
        // slot 0
        address owner;
        uint64 settlementWindow; // longest milestone window
        uint8 requiredApprovals; // highest milestone threshold
        Status status;
        // slot 1
        address token;
        uint64 triggeredAt;
        // slot 2
        address recipient;
        uint64 expiresAt; // latest milestone deadline once triggered
        // slot 3
        uint64 registeredAt;
        uint64 executedAt;
        uint8 milestoneCount;
        uint8 settledMilestones;
        uint8 releasedMilestones;
        // remaining slots
        uint256 amount; // sum of the milestone allocations
        uint256 parentId;
        /// 0: trigger when the parent is fully executed (every milestone
        /// released); k > 0: trigger when the parent's milestone k-1 is released.
        uint256 parentMilestone;
        bytes32 offchainId;
        bytes32 sponsorProjectId;
        bytes32 upstreamProjectId;
        bytes32 downstreamProjectId;
        bytes32 triggerRef;
        bytes32 executionRef; // reference of the latest released milestone
    }

    struct Milestone {
        uint256 amount;
        uint64 settlementWindow;
        uint64 expiresAt;
        uint64 settledAt;
        uint8 requiredApprovals;
        MilestoneStatus status;
        bytes32 executionRef;
    }

    function getCommitment(uint256 commitmentId) external view returns (Commitment memory);

    function getMilestone(uint256 commitmentId, uint256 milestoneIndex) external view returns (Milestone memory);

    function isApprover(uint256 commitmentId, address account) external view returns (bool);

    function markMilestoneReleased(uint256 commitmentId, uint256 milestoneIndex, bytes32 executionRef) external;

    function expireMilestone(uint256 commitmentId, uint256 milestoneIndex) external;
}
