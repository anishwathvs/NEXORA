import type {
  CommitmentStatus,
  EscrowRecordStatus,
  EventSource,
  EventStatus,
  ExecutionStatus,
  FundingStatus,
  PrReviewStatus,
  RiskLevel,
  Severity,
} from '../../lib/api/types'
import { Badge, type Tone } from './Badge'

type Entry = { label: string; tone: Tone; hint?: string }

export const commitmentStatusMeta: Record<CommitmentStatus, Entry> = {
  DRAFT: { label: 'Draft', tone: 'outline', hint: 'Not active; can still be edited' },
  ACTIVE: { label: 'Active', tone: 'blue', hint: 'Waiting for a matching upstream event' },
  TRIGGERED: { label: 'Triggered', tone: 'warning', hint: 'A matching event occurred; migration due before the deadline' },
  MIGRATION_SUBMITTED: { label: 'Migration submitted', tone: 'warning', hint: 'Waiting for maintainer review' },
  APPROVED: { label: 'Approved', tone: 'teal', hint: 'Approved off-chain; awaiting on-chain settlement' },
  EXECUTING: { label: 'Executing', tone: 'teal', hint: 'Settlement transaction submitted, not yet confirmed' },
  EXECUTED: { label: 'Completed', tone: 'success', hint: 'Settlement confirmed on-chain' },
  EXPIRED: { label: 'Expired', tone: 'neutral', hint: 'Deadline passed without an approved migration' },
  CANCELLED: { label: 'Cancelled', tone: 'neutral' },
}

export const fundingStatusMeta: Record<FundingStatus, Entry> = {
  UNFUNDED: { label: 'Not funded', tone: 'outline', hint: 'No confirmed escrow deposit' },
  PARTIALLY_FUNDED: { label: 'Partially funded', tone: 'warning', hint: 'Confirmed deposits cover part of the amount' },
  FUNDED: { label: 'Funded · confirmed', tone: 'teal', hint: 'Escrow deposits confirmed on-chain cover the full amount' },
  RELEASED: { label: 'Released', tone: 'success', hint: 'Escrow released to the recipient' },
  REFUNDED: { label: 'Refunded', tone: 'neutral' },
}

export const executionStatusMeta: Record<ExecutionStatus, Entry> = {
  PENDING: { label: 'Pending settlement', tone: 'outline', hint: 'Approved off-chain; no transaction submitted yet' },
  SUBMITTED: { label: 'Submitted · unconfirmed', tone: 'warning', hint: 'Transaction sent; waiting for confirmation' },
  CONFIRMED: { label: 'Confirmed on-chain', tone: 'success' },
  FAILED: { label: 'Failed', tone: 'danger' },
}

export const escrowStatusMeta: Record<EscrowRecordStatus, Entry> = {
  PENDING_CONFIRMATION: { label: 'Pending confirmation', tone: 'warning', hint: 'Recorded; not yet confirmed on-chain' },
  CONFIRMED: { label: 'Confirmed on-chain', tone: 'success' },
  FAILED: { label: 'Failed', tone: 'danger' },
}

export const eventStatusMeta: Record<EventStatus, Entry> = {
  RECEIVED: { label: 'Not processed', tone: 'outline' },
  PROCESSING: { label: 'Processing', tone: 'blue' },
  PROCESSED: { label: 'Processed', tone: 'success' },
  FAILED: { label: 'Failed', tone: 'danger' },
}

export const eventSourceMeta: Record<EventSource, Entry> = {
  MANUAL: { label: 'Manually registered', tone: 'warning', hint: 'Entered by a maintainer, not received from GitHub' },
  GITHUB: { label: 'GitHub', tone: 'neutral', hint: 'From a signed GitHub webhook or a GitHub URL; see the verification badge' },
  CHAIN_REACTION: { label: 'Chain reaction', tone: 'navy', hint: 'Emitted after a confirmed downstream migration' },
  SIMULATED: { label: 'Simulated (demo)', tone: 'outline', hint: 'A demonstration event that did not happen; it never settles on-chain automatically' },
}

export const reviewStatusMeta: Record<PrReviewStatus, Entry> = {
  PENDING_REVIEW: { label: 'Pending review', tone: 'blue' },
  CHANGES_REQUESTED: { label: 'Changes requested', tone: 'warning' },
  APPROVED: { label: 'Approved', tone: 'success' },
  REJECTED: { label: 'Rejected', tone: 'danger' },
}

export const severityMeta: Record<Severity, Entry> = {
  LOW: { label: 'Low', tone: 'neutral' },
  MEDIUM: { label: 'Medium', tone: 'blue' },
  HIGH: { label: 'High', tone: 'warning' },
  CRITICAL: { label: 'Critical', tone: 'danger' },
}

export const riskLevelMeta: Record<RiskLevel, Entry> = {
  LOW: { label: 'Low risk', tone: 'success' },
  MEDIUM: { label: 'Medium risk', tone: 'blue' },
  HIGH: { label: 'High risk', tone: 'warning' },
  CRITICAL: { label: 'Critical risk', tone: 'danger' },
}

function make<K extends string>(meta: Record<K, Entry>) {
  return function StatusBadgeFor({ value, className }: { value: K; className?: string }) {
    const m = meta[value] ?? { label: value, tone: 'neutral' as const }
    return (
      <Badge tone={m.tone} dot title={m.hint} className={className}>
        {m.label}
      </Badge>
    )
  }
}

export const CommitmentStatusBadge = make(commitmentStatusMeta)
export const FundingStatusBadge = make(fundingStatusMeta)
export const ExecutionStatusBadge = make(executionStatusMeta)
export const EscrowStatusBadge = make(escrowStatusMeta)
export const EventStatusBadge = make(eventStatusMeta)
export const EventSourceBadge = make(eventSourceMeta)
export const ReviewStatusBadge = make(reviewStatusMeta)
export const SeverityBadge = make(severityMeta)
export const RiskLevelBadge = make(riskLevelMeta)
