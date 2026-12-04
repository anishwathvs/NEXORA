import { ConflictException } from '@nestjs/common';
import type {
  CommitmentStatus,
  EventType,
  FundingStatus,
  Severity,
} from '../../generated/prisma/client.js';

/**
 * Commitment domain rules. Pure functions shared by the API, the event
 * processor, the Chain Reaction Engine and the What-If Simulator.
 */

// ─── State machine ──────────────────────────────────────────────────────────

export const COMMITMENT_TRANSITIONS: Record<
  CommitmentStatus,
  readonly CommitmentStatus[]
> = {
  DRAFT: ['ACTIVE', 'CANCELLED'],
  ACTIVE: ['TRIGGERED', 'CANCELLED'],
  // EXECUTED when the remaining milestones lapse after an earlier release.
  TRIGGERED: ['MIGRATION_SUBMITTED', 'EXPIRED', 'EXECUTED'],
  // Back to TRIGGERED when reviewers reject or request changes, or when the
  // milestone under review expires while others remain open.
  MIGRATION_SUBMITTED: ['APPROVED', 'TRIGGERED', 'EXPIRED', 'EXECUTED'],
  // EXPIRED when the on-chain settlement window closes before release;
  // TRIGGERED / EXECUTED when only the approved milestone lapsed.
  APPROVED: ['EXECUTING', 'EXPIRED', 'TRIGGERED', 'EXECUTED'],
  // Back to APPROVED when an on-chain execution fails and must be retried;
  // TRIGGERED when a milestone was released and others remain open.
  EXECUTING: ['EXECUTED', 'APPROVED', 'TRIGGERED'],
  EXECUTED: [],
  EXPIRED: [],
  CANCELLED: [],
};

export const TERMINAL_STATUSES: readonly CommitmentStatus[] = [
  'EXECUTED',
  'EXPIRED',
  'CANCELLED',
];

export function canTransition(
  from: CommitmentStatus,
  to: CommitmentStatus,
): boolean {
  return COMMITMENT_TRANSITIONS[from].includes(to);
}

export function assertTransition(
  from: CommitmentStatus,
  to: CommitmentStatus,
): void {
  if (!canTransition(from, to)) {
    throw new ConflictException(
      `Invalid commitment transition ${from} → ${to}`,
    );
  }
}

// ─── Condition evaluation ───────────────────────────────────────────────────

export const SEVERITY_RANK: Record<Severity, number> = {
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
  CRITICAL: 4,
};

export interface MatchableEvent {
  projectId: string;
  type: EventType;
  severity: Severity;
  version?: string | null;
  previousVersion?: string | null;
}

export interface MatchableCommitment {
  status: CommitmentStatus;
  upstreamProjectId: string;
  triggerEventType: EventType;
  minSeverity: Severity | null;
  requireMajorVersionBump: boolean;
  requireFullFunding?: boolean;
  fundingStatus?: FundingStatus;
}

export interface ConditionCheck {
  condition:
    | 'status'
    | 'upstream'
    | 'eventType'
    | 'minSeverity'
    | 'majorVersionBump'
    | 'fullFunding'
    | 'parentMilestone'
    | 'versionImpact';
  passed: boolean;
  detail: string;
}

export interface CommitmentEvaluation {
  eligible: boolean;
  checks: ConditionCheck[];
}

/** Extracts the major version from "1.2.3", "v2", "=3.0.0-beta" etc. */
export function parseMajorVersion(
  version: string | null | undefined,
): number | null {
  if (!version) return null;
  const match = /^\s*[v=]?(\d+)(?:\.|$|-|\+)/i.exec(version);
  return match ? Number(match[1]) : null;
}

export function isMajorVersionBump(
  previous: string | null | undefined,
  next: string | null | undefined,
): boolean | null {
  const a = parseMajorVersion(previous);
  const b = parseMajorVersion(next);
  if (a === null || b === null) return null;
  return b > a;
}

/**
 * Explains whether an event satisfies a commitment's WHEN and IF clauses.
 * `assumeStatus` lets the simulator evaluate as if the commitment were ACTIVE.
 */
export function evaluateCommitment(
  commitment: MatchableCommitment,
  event: MatchableEvent,
  options: { assumeStatus?: CommitmentStatus } = {},
): CommitmentEvaluation {
  const status = options.assumeStatus ?? commitment.status;
  const checks: ConditionCheck[] = [
    {
      condition: 'status',
      passed: status === 'ACTIVE',
      detail:
        status === 'ACTIVE'
          ? 'Commitment is active'
          : `Commitment is ${status}, not ACTIVE`,
    },
    {
      condition: 'upstream',
      passed: commitment.upstreamProjectId === event.projectId,
      detail:
        commitment.upstreamProjectId === event.projectId
          ? 'Event comes from the commitment’s upstream project'
          : 'Event comes from a different project',
    },
    {
      condition: 'eventType',
      passed: commitment.triggerEventType === event.type,
      detail: `WHEN ${commitment.triggerEventType}; event is ${event.type}`,
    },
  ];

  if (commitment.minSeverity) {
    const passed =
      SEVERITY_RANK[event.severity] >= SEVERITY_RANK[commitment.minSeverity];
    checks.push({
      condition: 'minSeverity',
      passed,
      detail: `IF severity ≥ ${commitment.minSeverity}; event severity is ${event.severity}`,
    });
  }

  if (commitment.requireMajorVersionBump) {
    const bump = isMajorVersionBump(event.previousVersion, event.version);
    checks.push({
      condition: 'majorVersionBump',
      passed: bump === true,
      detail:
        bump === null
          ? 'IF major version bump; event lacks parseable version and previousVersion'
          : `IF major version bump; ${event.previousVersion} → ${event.version} is ${bump ? '' : 'not '}a major bump`,
    });
  }

  if (commitment.requireFullFunding) {
    // Only on-chain confirmed deposits move fundingStatus to FUNDED.
    const funding = commitment.fundingStatus ?? 'UNFUNDED';
    checks.push({
      condition: 'fullFunding',
      passed: funding === 'FUNDED',
      detail:
        funding === 'FUNDED'
          ? 'IF fully funded; escrow is confirmed as fully funded'
          : `IF fully funded; escrow funding is ${funding}`,
    });
  }

  return { eligible: checks.every((c) => c.passed), checks };
}

// ─── Term validation ────────────────────────────────────────────────────────

export interface CommitmentTerms {
  sponsorProjectId: string;
  upstreamProjectId: string;
  downstreamProjectId: string;
  triggerEventType: EventType;
  minSeverity?: Severity | null;
  requireMajorVersionBump: boolean;
  requiredApprovals: number;
  deadlineDays: number;
  requireFullFunding?: boolean;
}

const VERSIONED_EVENTS: readonly EventType[] = ['RELEASE', 'BREAKING_CHANGE'];

/** Business rules on the terms themselves (no database access). */
export function validateCommitmentTerms(terms: CommitmentTerms): string[] {
  const errors: string[] = [];
  if (terms.upstreamProjectId === terms.downstreamProjectId) {
    errors.push(
      'upstreamProjectId and downstreamProjectId must be different projects',
    );
  }
  // A downstream project may fund its own migration (PS-BLK-01: "Project B
  // creates a commitment and deposits funds"). That is not self-dealing:
  // reviewers are never maintainers of the downstream project (see
  // ApprovalsService.authorizeReviewer), so the upstream maintainers approve.
  if (
    terms.requireMajorVersionBump &&
    !VERSIONED_EVENTS.includes(terms.triggerEventType)
  ) {
    errors.push(
      `requireMajorVersionBump only applies to ${VERSIONED_EVENTS.join(' or ')} triggers`,
    );
  }
  if (
    !Number.isInteger(terms.requiredApprovals) ||
    terms.requiredApprovals < 1 ||
    terms.requiredApprovals > 10
  ) {
    errors.push('requiredApprovals must be an integer between 1 and 10');
  }
  if (
    !Number.isInteger(terms.deadlineDays) ||
    terms.deadlineDays < 1 ||
    terms.deadlineDays > 365
  ) {
    errors.push('deadlineDays must be an integer between 1 and 365');
  }
  return errors;
}

/** Human-readable WHEN / IF / THEN rendering of a commitment. */
export function describeCommitment(c: {
  triggerEventType: EventType;
  minSeverity: Severity | null;
  requireMajorVersionBump: boolean;
  requiredApprovals: number;
  deadlineDays: number;
  requireFullFunding?: boolean;
  amount: { toString(): string };
  tokenSymbol: string;
  upstreamName: string;
  downstreamName: string;
}): string {
  const conditions = [
    c.minSeverity ? `severity ≥ ${c.minSeverity}` : null,
    c.requireMajorVersionBump ? 'it is a major version bump' : null,
    c.requireFullFunding ? 'the escrow is fully funded' : null,
    `${c.downstreamName} submits a migration PR within ${c.deadlineDays} day(s)`,
    `${c.requiredApprovals} authorised maintainer approval(s)`,
  ].filter(Boolean);
  return `WHEN ${c.upstreamName} emits ${c.triggerEventType} IF ${conditions.join(' AND ')} THEN fund ${c.downstreamName} with ${c.amount.toString()} ${c.tokenSymbol}`;
}
