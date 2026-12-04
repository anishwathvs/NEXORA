/**
 * Types of the NEXORA REST API responses, mirroring the backend's Prisma
 * models and service return shapes. Decimals and big integers arrive as
 * strings; dates as ISO strings.
 */

export type UserRole = 'USER' | 'ADMIN'
export type ProjectStatus = 'ACTIVE' | 'ARCHIVED'
export type Ecosystem = 'NPM' | 'PYPI' | 'MAVEN' | 'CARGO' | 'GO' | 'RUBYGEMS' | 'NUGET' | 'OTHER'
export type MaintainerRole = 'OWNER' | 'MAINTAINER'
export type DependencyType = 'RUNTIME' | 'DEVELOPMENT' | 'PEER' | 'BUILD'
export type EventType =
  | 'RELEASE'
  | 'BREAKING_CHANGE'
  | 'SECURITY_ADVISORY'
  | 'DEPRECATION'
  | 'MAINTAINER_ABANDONMENT'
  | 'MIGRATION_COMPLETED'
export type Severity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL'
export type EventSource = 'MANUAL' | 'GITHUB' | 'CHAIN_REACTION' | 'SIMULATED'
export type EventStatus = 'RECEIVED' | 'PROCESSING' | 'PROCESSED' | 'FAILED'
export type CommitmentStatus =
  | 'DRAFT'
  | 'ACTIVE'
  | 'TRIGGERED'
  | 'MIGRATION_SUBMITTED'
  | 'APPROVED'
  | 'EXECUTING'
  | 'EXECUTED'
  | 'EXPIRED'
  | 'CANCELLED'
export type FundingStatus = 'UNFUNDED' | 'PARTIALLY_FUNDED' | 'FUNDED' | 'RELEASED' | 'REFUNDED'
export type EscrowRecordType = 'DEPOSIT' | 'RELEASE' | 'REFUND'
export type EscrowRecordStatus = 'PENDING_CONFIRMATION' | 'CONFIRMED' | 'FAILED'
export type PrReviewStatus = 'PENDING_REVIEW' | 'CHANGES_REQUESTED' | 'APPROVED' | 'REJECTED'
export type PrMetadataStatus = 'NOT_FETCHED' | 'FETCHED' | 'UNAVAILABLE'
export type ApprovalDecision = 'APPROVE' | 'REQUEST_CHANGES' | 'REJECT'
export type ExecutionStatus = 'PENDING' | 'SUBMITTED' | 'CONFIRMED' | 'FAILED'
export type MilestoneStatus = 'PENDING' | 'OPEN' | 'RELEASED' | 'EXPIRED'
export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL'

export interface Page<T> {
  items: T[]
  total: number
  skip: number
  take: number
}

export interface PublicUser {
  id: string
  walletAddress: string
  displayName: string | null
  githubUsername: string | null
  role: UserRole
  createdAt: string
}

export interface Profile extends PublicUser {
  email: string | null
  lastLoginAt: string | null
  updatedAt: string
  maintainerships: { role: MaintainerRole; project: { id: string; name: string; githubFullName: string } }[]
}

export interface Project {
  id: string
  name: string
  description: string | null
  githubFullName: string
  githubOwner: string
  githubRepo: string
  repositoryUrl: string
  ecosystem: Ecosystem
  packageName: string | null
  homepageUrl: string | null
  payoutAddress: string | null
  status: ProjectStatus
  ownerId: string
  createdAt: string
  updatedAt: string
  /** What GitHub's API said about the repository when last checked. */
  repositoryStatus?: RepositoryCheckStatus
  githubRepoId?: string | null
  repositoryPrivate?: boolean | null
  repositoryArchived?: boolean | null
  defaultBranch?: string | null
  repositoryCheckedAt?: string | null
  repositoryDetail?: string | null
  /** VERIFIED only on evidence of write/admin access: a committed file or a signed webhook. */
  ownershipStatus?: OwnershipStatus
  ownershipMethod?: OwnershipMethod | null
  ownershipVerifiedAt?: string | null
  ownershipDetail?: string | null
}

export type RepositoryCheckStatus = 'NOT_CHECKED' | 'FOUND' | 'NOT_FOUND' | 'UNAVAILABLE'
export type OwnershipStatus = 'UNVERIFIED' | 'VERIFIED'
export type OwnershipMethod = 'SIGNED_WEBHOOK' | 'REPOSITORY_FILE'

export interface ProjectListItem extends Project {
  _count: { dependents: number; upstreamDependencies: number; maintainers: number }
}

export interface Maintainer {
  id: string
  projectId: string
  userId: string
  role: MaintainerRole
  addedById: string | null
  createdAt: string
  user: PublicUser
}

export interface ProjectDetail extends Project {
  owner: PublicUser
  maintainers: Maintainer[]
  _count: {
    dependents: number
    upstreamDependencies: number
    sponsoredCommitments: number
    incomingCommitments: number
    events: number
  }
}

export interface ProjectSummary {
  id: string
  name: string
  githubFullName: string
  ecosystem?: Ecosystem
  status: ProjectStatus
  payoutAddress?: string | null
}

export interface Dependency {
  id: string
  upstreamProjectId: string
  downstreamProjectId: string
  versionRange: string | null
  dependencyType: DependencyType
  createdById: string
  createdAt: string
  upstreamProject: ProjectSummary
  downstreamProject: ProjectSummary
}

export interface GraphNode {
  id: string
  data: ProjectSummary & {
    packageName: string | null
    repositoryUrl: string
    depth: number | null
    relation: 'root' | 'upstream' | 'downstream' | null
  }
}

export interface GraphEdge {
  id: string
  source: string
  target: string
  data: { dependencyType: DependencyType; versionRange: string | null; activeCommitments: number }
}

export interface GraphData {
  rootProjectId: string | null
  truncated: boolean
  nodes: GraphNode[]
  edges: GraphEdge[]
}

export interface Commitment {
  id: string
  title: string
  description: string | null
  sponsorProjectId: string
  upstreamProjectId: string
  downstreamProjectId: string
  dependencyId: string
  createdById: string
  status: CommitmentStatus
  triggerEventType: EventType
  minSeverity: Severity | null
  requireMajorVersionBump: boolean
  requireFullFunding: boolean
  requiredApprovals: number
  deadlineDays: number
  actionType: 'FUND_MIGRATION'
  amount: string
  tokenSymbol: string
  tokenAddress: string | null
  recipientAddress: string | null
  fundingStatus: FundingStatus
  fundedAmount: string
  /** On-chain link: set by the server's chain listener after verification only. */
  onchainChainId: number | null
  onchainId: string | null
  onchainOwner: string | null
  onchainStatus: OnchainStatus | null
  onchainApprovers: string[]
  onchainAmount: string | null
  onchainParentId: string | null
  /** 0: triggers on the parent's full execution; k: on its milestone k. */
  onchainParentMilestone: number | null
  onchainRegisteredTxHash: string | null
  onchainLinkedAt: string | null
  settlementExpiresAt: string | null
  triggeredByEventId: string | null
  activatedAt: string | null
  triggeredAt: string | null
  deadlineAt: string | null
  approvedAt: string | null
  executedAt: string | null
  cancelledAt: string | null
  expiredAt: string | null
  createdAt: string
  updatedAt: string
}

export interface CommitmentListItem extends Commitment {
  sponsorProject: ProjectSummary
  upstreamProject: ProjectSummary
  downstreamProject: ProjectSummary
  milestones: MilestoneSummary[]
}

/** A payable part of a commitment (a commitment has 1–10). */
export interface Milestone {
  id: string
  commitmentId: string
  /** 0-based, the on-chain milestone index. */
  index: number
  title: string
  amount: string
  deadlineDays: number
  requiredApprovals: number
  status: MilestoneStatus
  deadlineAt: string | null
  executionRef: string | null
  releasedAt: string | null
  expiredAt: string | null
}

/** Milestone with amounts derived from confirmed escrow records only. */
export interface MilestoneWithAccounting extends Milestone {
  releasedAmount: string
  refundedAmount: string
  remainingAmount: string
}

export type MilestoneSummary = Pick<Milestone, 'index' | 'title' | 'amount' | 'requiredApprovals' | 'status' | 'deadlineAt'>

export interface EscrowRecord {
  id: string
  commitmentId: string
  type: EscrowRecordType
  status: EscrowRecordStatus
  amount: string
  tokenSymbol: string
  tokenAddress: string | null
  fromAddress: string | null
  toAddress: string | null
  chainId: number
  txHash: string | null
  blockNumber: string | null
  milestoneIndex: number | null
  recordedById: string | null
  confirmedAt: string | null
  createdAt: string
}

export interface Approval {
  id: string
  migrationPrId: string
  approverId: string
  approverProjectId: string
  decision: ApprovalDecision
  comment: string | null
  createdAt: string
  approver?: Pick<PublicUser, 'id' | 'walletAddress' | 'displayName' | 'githubUsername'>
}

export interface MigrationPR {
  id: string
  commitmentId: string
  projectId: string
  submittedById: string
  prUrl: string
  repositoryFullName: string
  prNumber: number
  milestoneIndex: number
  title: string | null
  notes: string | null
  reviewStatus: PrReviewStatus
  metadataStatus: PrMetadataStatus
  prState: string | null
  merged: boolean | null
  mergedAt: string | null
  headSha: string | null
  githubAuthor: string | null
  metadata: {
    title?: string
    additions?: number
    deletions?: number
    changedFiles?: number
    baseRef?: string
    htmlUrl?: string
    reviews?: { approved: number; changesRequested: number; commented: number }
  } | null
  metadataFetchedAt: string | null
  metadataError: string | null
  createdAt: string
  updatedAt: string
}

export interface MigrationListItem extends MigrationPR {
  commitment: Pick<Commitment, 'id' | 'title' | 'status' | 'requiredApprovals' | 'deadlineAt'> & { milestones: MilestoneSummary[] }
  _count: { approvals: number }
}

export interface MigrationDetail extends MigrationPR {
  approvals: Approval[]
  commitment: Pick<Commitment, 'id' | 'title' | 'status' | 'requiredApprovals'> & { milestones: MilestoneSummary[] }
}

export interface Execution {
  id: string
  commitmentId: string
  migrationPrId: string | null
  milestoneIndex: number
  status: ExecutionStatus
  amount: string
  tokenSymbol: string
  recipientAddress: string | null
  chainId: number
  txHash: string | null
  blockNumber: string | null
  failureReason: string | null
  triggeredById: string | null
  submittedAt: string | null
  confirmedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface ExecutionListItem extends Execution {
  commitment: Pick<Commitment, 'id' | 'title' | 'status' | 'upstreamProjectId' | 'downstreamProjectId' | 'sponsorProjectId'> & { milestones: MilestoneSummary[] }
  migrationPr: Pick<MigrationPR, 'id' | 'prUrl' | 'reviewStatus' | 'milestoneIndex'> | null
}

export interface ExecutionDetail extends Execution {
  commitment: Commitment & { milestones: MilestoneSummary[] }
  migrationPr: (MigrationPR & { approvals: Approval[] }) | null
  reactionEvents: { id: string; type: EventType; status: EventStatus; projectId: string; impactSummary: ImpactSummary | null }[]
}

export interface CommitmentDetail extends CommitmentListItem {
  summary: string
  triggeredByEvent: Pick<NexoraEvent, 'id' | 'type' | 'severity' | 'title' | 'version' | 'occurredAt'> | null
  escrowRecords: EscrowRecord[]
  migrations: (MigrationPR & { approvals: Approval[] })[]
  executions: Execution[]
  milestones: MilestoneWithAccounting[]
}

export interface ConditionCheck {
  condition: 'status' | 'upstream' | 'eventType' | 'minSeverity' | 'majorVersionBump' | 'fullFunding' | 'parentMilestone' | 'versionImpact'
  passed: boolean
  detail: string
}

export interface ImpactedProject {
  projectId: string
  name: string
  githubFullName: string
  depth: number
  /** Direct dependents: the version range they declared. */
  versionRange?: string | null
  /** Absent on events processed before version-aware impact existed. */
  verdict?: 'AFFECTED' | 'UNAFFECTED' | 'UNKNOWN'
  reason?: string
  viaProjectId?: string
}

export interface ImpactSummary {
  affectedProjects: ImpactedProject[]
  /** Absent on events processed before version-aware impact existed. */
  unaffectedProjects?: ImpactedProject[]
  evaluatedCommitments: { commitmentId: string; eligible: boolean; checks: ConditionCheck[] }[]
  triggeredCommitmentIds: string[]
}

export interface NexoraEvent {
  id: string
  projectId: string
  type: EventType
  severity: Severity
  source: EventSource
  status: EventStatus
  title: string
  description: string | null
  version: string | null
  previousVersion: string | null
  sourceUrl: string | null
  externalId: string | null
  affectedRange: string | null
  registeredById: string | null
  sourceExecutionId: string | null
  occurredAt: string
  processedAt: string | null
  verificationStatus: EventVerificationStatus
  verifiedAt: string | null
  verificationDetail: string | null
  processingError: string | null
  impactSummary: ImpactSummary | null
  createdAt: string
  project: { id: string; name: string; githubFullName: string }
}

export interface EventDetail extends NexoraEvent {
  triggeredCommitments: { id: string; title: string; status: CommitmentStatus; downstreamProjectId: string }[]
}

export interface FundingSummary {
  commitmentId: string
  tokenSymbol: string
  amount: string
  confirmedAmount: string
  pendingAmount: string
  fundingGap: string
  fundingStatus: FundingStatus
  balances: EscrowBalances
}

/**
 * Escrow balances from confirmed on-chain records only.
 * deposited = released + refunded + held.
 */
export interface EscrowBalances {
  deposited: string
  released: string
  refunded: string
  held: string
  /** Held and reserved for milestones still pending or open. */
  locked: string
  /** Held but no longer reserved: refundable by the sponsor. */
  unlocked: string
  /** Deposits reported by a wallet, not yet confirmed on-chain. */
  pending: string
  invariantHolds: boolean
  milestones: Pick<MilestoneWithAccounting, 'index' | 'title' | 'amount' | 'status' | 'deadlineAt' | 'releasedAmount' | 'refundedAmount' | 'remainingAmount'>[]
}

export interface CommitmentValidation {
  valid: boolean
  errors: string[]
  warnings: string[]
  dependencyId: string | null
  summary: string | null
}

export type RiskFactorKey =
  | 'activeIncidents'
  | 'commitmentCoverage'
  | 'escrowFunding'
  | 'deadlinePressure'
  | 'dependencyExposure'

export interface RiskFactor {
  key: RiskFactorKey
  weight: number
  value: number
  contribution: number
  explanation: string
  evidence: Record<string, unknown>
}

export interface RiskAssessment {
  project: { id: string; name: string; githubFullName: string }
  assessedAt: string
  windowDays: number
  score: number
  level: RiskLevel
  factors: RiskFactor[]
  context: {
    upstreamProjects: number
    downstreamDependents: number
    incidents: { id: string; projectId: string; type: EventType; severity: Severity; title: string; occurredAt: string }[]
  }
}

export interface RiskBatch {
  items: { projectId: string; score: number; level: RiskLevel; assessedAt: string }[]
}

export interface SimulatedCommitment {
  commitmentId: string
  title: string
  status: CommitmentStatus
  upstreamProjectId: string
  downstreamProjectId: string
  sponsorProjectId: string
  stage: number
  eligible: boolean
  checks: ConditionCheck[]
  amount: string
  fundedAmount: string
  fundingGap: string
  tokenSymbol: string
}

export interface SimulationResult {
  simulated: true
  persisted: false
  scenario: {
    projectId: string
    eventType: EventType
    severity: Severity
    version?: string
    previousVersion?: string
    maxDepth: number
    includeCascade: boolean
    project: { id: string; name: string; githubFullName: string }
  }
  summary: {
    affectedProjectCount: number
    coveredProjectCount: number
    uncoveredProjectIds: string[]
    eligibleCommitmentCount: number
    evaluatedCommitmentCount: number
    fundingByToken: { tokenSymbol: string; required: string; funded: string; fundingGap: string }[]
  }
  affectedProjects: {
    projectId: string
    name: string | null
    githubFullName: string | null
    depth: number
    eligibleCommitmentIds: string[]
    covered: boolean
    fundingGapByToken: Record<string, string>
  }[]
  commitments: SimulatedCommitment[]
}

export interface Overview {
  generatedAt: string
  projects: { active: number; archived: number; maintainedByMe: number }
  dependencies: { total: number }
  commitments: {
    byStatus: Partial<Record<CommitmentStatus, number>>
    byFundingStatus: Partial<Record<FundingStatus, number>>
  }
  events: { byStatus: Partial<Record<EventStatus, number>> }
  executions: { byStatus: Partial<Record<ExecutionStatus, number>> }
  migrations: { byReviewStatus: Partial<Record<PrReviewStatus, number>> }
  escrow: {
    tokenSymbol: string
    commitments: number
    committed: string
    confirmedFunded: string
    /** Confirmed on-chain movements, from escrow records. */
    released: string
    refunded: string
    /** Held for milestones still pending or open. */
    locked: string
    /** Deposits awaiting on-chain confirmation. */
    pending: string
  }[]
  notifications: { unread: number }
}

export interface Notification {
  id: string
  userId: string
  type: string
  title: string
  body: string
  entityType: string | null
  entityId: string | null
  readAt: string | null
  createdAt: string
}

export interface AuditEntry {
  id: string
  actorId: string | null
  action: string
  entityType: string
  entityId: string
  metadata: Record<string, unknown> | null
  createdAt: string
  actor: { id: string; walletAddress: string; displayName: string | null } | null
}

export interface ReviewEligibility {
  canReview: boolean
  asProjectId: string | null
  reason: string | null
  /** The commitment is registered on-chain: approving needs an EIP-712 release signature. */
  requiresReleaseSignature?: boolean
}

// ─── Blockchain ─────────────────────────────────────────────────────────────

export type OnchainStatus = 'REGISTERED' | 'ACTIVE' | 'TRIGGERED' | 'EXECUTED' | 'CANCELLED' | 'EXPIRED'
export type EventVerificationStatus = 'UNVERIFIED' | 'VERIFIED' | 'FAILED'

export interface ChainConfig {
  enabled: boolean
  chainId: number
  chainName: string
  nativeCurrency: { name: string; symbol: string; decimals: number }
  publicRpcUrl: string | null
  explorerUrl: string | null
  contracts: { CommitmentRegistry: string; EscrowManager: string } | null
  testToken: { address: string } | null
  eip712: { name: string; version: string; chainId: number; verifyingContract: string } | null
  finality: 'finalized' | number
  faucet: { available: boolean; amount: string; cooldownSeconds: number }
}

export interface ChainHealth {
  enabled: boolean
  healthy: boolean
  chainId: number
  rpcChainId: number | null
  checkedAt: string | null
  problems: string[]
}

export interface ChainStatus {
  health: ChainHealth
  lastProcessedBlock: number | null
  processedLogs: Partial<Record<'APPLIED' | 'IGNORED' | 'REJECTED', number>>
  recentRejections: ProcessedLog[]
  openTransactions: number
}

export interface ProcessedLog {
  id: string
  chainId: number
  txHash: string
  logIndex: number
  blockNumber: string
  address: string
  eventName: string
  outcome: 'APPLIED' | 'IGNORED' | 'REJECTED'
  detail: string | null
  commitmentId: string | null
  processedAt: string
}

export interface ChainTransaction {
  id: string
  kind: 'TRIGGER' | 'TRIGGER_BY_PARENT' | 'RELEASE' | 'FAUCET' | 'EXPIRE_MILESTONE'
  milestoneIndex: number | null
  status: 'PENDING' | 'SUBMITTED' | 'CONFIRMED' | 'FAILED'
  txHash: string | null
  blockNumber: string | null
  error: string | null
  createdAt: string
}

export interface OnchainActivity {
  chainId: number
  enabled: boolean
  linked: boolean
  onchain: {
    id: string | null
    owner: string | null
    status: OnchainStatus | null
    approvers: string[]
    amount: string | null
    parentId: string | null
    parentMilestone: number | null
    registeredTxHash: string | null
    settlementExpiresAt: string | null
  }
  logs: ProcessedLog[]
  transactions: ChainTransaction[]
}

export interface RegisterParams {
  offchainId: string
  sponsorProjectId: string
  upstreamProjectId: string
  downstreamProjectId: string
  token: string
  recipient: string
  amount: string
  settlementWindow: string
  requiredApprovals: number
  approvers: string[]
  parentId: string
}

export interface RegistrationPlan {
  ready: boolean
  blockers: string[]
  chainId: number
  contract: string
  escrow: string
  owner: string
  token: { address: string; decimals: number; symbol: string } | null
  parentCandidates: {
    id: string
    title: string
    onchainId: string
    onchainStatus: OnchainStatus | null
    milestones: Pick<Milestone, 'index' | 'title' | 'amount' | 'status'>[]
  }[]
  params: RegisterParams | null
  /** register (one milestone, no parent milestone) or registerWithMilestones. */
  function: 'register' | 'registerWithMilestones'
  milestones: { title: string; amount: string; settlementWindow: string; requiredApprovals: number }[] | null
  parentMilestone: number
}

export interface ReleaseTypedData {
  domain: { name: string; version: string; chainId: number; verifyingContract: string }
  types: { ReleaseApproval: { name: string; type: string }[] }
  primaryType: 'ReleaseApproval'
  message: {
    commitmentId: string
    milestoneIndex: string
    migrationRef: string
    recipient: string
    token: string
    amount: string
    deadline: string
  }
}

export interface ReleaseApprovalInfo {
  typedData: ReleaseTypedData
  isRegisteredApprover: boolean
  signedAt: string | null
}

export interface ReleasePackage {
  ready: boolean
  blockers: string[]
  executionId: string
  signatures: { signer: string; signature: string }[]
  typedData?: ReleaseTypedData
  call: {
    contract: string
    function: 'release'
    args: { commitmentId: string; milestoneIndex: string; migrationRef: string; deadline: string; signers: string[]; signatures: string[] }
  } | null
}

export interface FaucetResult {
  txHash: string
  to: string
  token: string
  amount: string
  status: 'SUBMITTED'
}

export interface HealthResponse {
  status: 'ok' | 'degraded'
  service: string
  uptimeSeconds: number
  timestamp: string
  database: { configured: boolean; reachable: boolean; error?: string }
}
