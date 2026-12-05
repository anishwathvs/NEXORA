import { http } from "./client";
import type {
  CommitmentStatus,
  EventSource,
  EventStatus,
  ExecutionStatus,
  FundingStatus,
  ImpactSummary,
  MilestoneStatus,
  PrMetadataStatus,
  PrReviewStatus,
  Severity,
} from "./types";

/** Where a fact came from. Set by the server from stored records, never upgraded here. */
export type Provenance =
  | "GITHUB_VERIFIED"
  | "GITHUB_UNVERIFIED"
  | "GITHUB_VERIFICATION_FAILED"
  | "MANUAL"
  | "SIMULATED"
  | "CHAIN_REACTION"
  | "ONCHAIN";

export interface ProjectRef {
  id: string;
  name: string;
  githubFullName: string;
}
interface UserRef {
  walletAddress: string;
  displayName: string | null;
}

export interface JourneyEvent {
  kind: "event";
  id: string;
  project: ProjectRef;
  type: string;
  severity: Severity;
  title: string;
  version: string | null;
  previousVersion: string | null;
  affectedRange: string | null;
  source: EventSource;
  sourceUrl: string | null;
  provenance: Provenance;
  automated: boolean;
  registeredBy: UserRef | null;
  verificationStatus: "UNVERIFIED" | "VERIFIED" | "FAILED";
  verificationDetail: string | null;
  status: EventStatus;
  occurredAt: string | null;
  createdAt: string;
  sourceExecution: {
    id: string;
    txHash: string | null;
    commitmentId: string;
  } | null;
  impact: ImpactSummary | null;
  commitments: JourneyCommitment[];
}

export interface JourneyExecution {
  id: string;
  milestoneIndex: number;
  status: ExecutionStatus;
  amount: string;
  tokenSymbol: string;
  recipientAddress: string | null;
  txHash: string | null;
  blockNumber: string | null;
  failureReason: string | null;
  submittedAt: string | null;
  confirmedAt: string | null;
  reactions: JourneyEvent[];
}

export interface JourneyCommitment {
  kind: "commitment";
  id: string;
  title: string;
  status: CommitmentStatus;
  triggerEventType: string;
  sponsor: ProjectRef;
  upstream: ProjectRef;
  downstream: ProjectRef;
  amount: string;
  tokenSymbol: string;
  requiredApprovals: number;
  network: { chainId: number; name: string } | null;
  onchain: {
    id: string | null;
    status: string | null;
    approvers: string[];
    registeredTxHash: string | null;
    parentId: string | null;
    parentMilestone: number | null;
    parentCommitment: { id: string; title: string } | null;
  };
  funding: {
    status: FundingStatus;
    balances: {
      deposited: string;
      released: string;
      refunded: string;
      held: string;
      locked?: string;
      pending?: string;
      invariantHolds: boolean;
    };
  };
  milestones: {
    index: number;
    title: string;
    amount: string;
    status: MilestoneStatus;
    requiredApprovals: number;
    deadlineAt: string | null;
  }[];
  migrations: {
    id: string;
    prUrl: string;
    milestoneIndex: number;
    reviewStatus: PrReviewStatus;
    metadataStatus: PrMetadataStatus;
    prState: string | null;
    merged: boolean | null;
    githubAuthor: string | null;
    headSha: string | null;
    submittedBy: UserRef;
    approvals: {
      decision: string;
      approver: UserRef;
      approverProject: ProjectRef;
      createdAt: string;
      signed: boolean;
    }[];
  }[];
  executions: JourneyExecution[];
  transactions: {
    id: string;
    kind:
      | "TRIGGER"
      | "TRIGGER_BY_PARENT"
      | "RELEASE"
      | "FAUCET"
      | "EXPIRE_MILESTONE";
    status: "PENDING" | "SUBMITTED" | "CONFIRMED" | "FAILED";
    txHash: string | null;
    blockNumber: string | null;
    milestoneIndex: number | null;
    error: string | null;
  }[];
  escrowRecords: {
    type: "DEPOSIT" | "RELEASE" | "REFUND";
    status: string;
    amount: string;
    txHash: string | null;
    milestoneIndex: number | null;
    fromAddress: string | null;
    toAddress: string | null;
    createdAt: string;
  }[];
}

export interface Journey {
  focusCommitmentId: string;
  root: JourneyEvent | null;
  commitments: JourneyCommitment[];
}

export const journeyApi = {
  get: (commitmentId: string) =>
    http.get<Journey>(`/commitments/${commitmentId}/journey`),
};
