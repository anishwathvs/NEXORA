import { http } from './client'
import type {
  AuditEntry,
  Commitment,
  CommitmentDetail,
  CommitmentListItem,
  CommitmentStatus,
  CommitmentValidation,
  EventType,
  FundingStatus,
  FundingSummary,
  Page,
  Severity,
} from './types'

export interface CommitmentBody {
  title: string
  description?: string
  sponsorProjectId: string
  upstreamProjectId: string
  downstreamProjectId: string
  trigger: { eventType: EventType }
  conditions: {
    minSeverity?: Severity | null
    requireMajorVersionBump: boolean
    requireFullFunding: boolean
    requiredApprovals: number
    deadlineDays: number
  }
  action: { type?: 'FUND_MIGRATION'; amount: string; tokenSymbol: string; tokenAddress?: string; recipientAddress?: string }
  /** Omitted: one milestone with the whole amount, deadline and threshold. */
  milestones?: MilestoneInput[]
}

export interface MilestoneInput {
  title: string
  amount: string
  deadlineDays: number
  requiredApprovals: number
}

export interface CommitmentUpdateBody {
  title?: string
  description?: string | null
  trigger?: { eventType: EventType }
  conditions?: Partial<CommitmentBody['conditions']>
  action?: Partial<CommitmentBody['action']>
  milestones?: MilestoneInput[]
}

export interface CommitmentQuery {
  projectId?: string
  role?: 'sponsor' | 'upstream' | 'downstream' | 'any'
  status?: CommitmentStatus
  fundingStatus?: FundingStatus
  mine?: boolean
  skip?: number
  take?: number
}

export const commitmentsApi = {
  list: (q: CommitmentQuery = {}) => http.get<Page<CommitmentListItem>>('/commitments', { ...q }),
  get: (id: string) => http.get<CommitmentDetail>(`/commitments/${id}`),
  validate: (body: CommitmentBody) => http.post<CommitmentValidation>('/commitments/validate', body),
  create: (body: CommitmentBody) =>
    http.post<Commitment & { summary: string | null; warnings: string[] }>('/commitments', body),
  update: (id: string, body: CommitmentUpdateBody) => http.patch<Commitment>(`/commitments/${id}`, body),
  activate: (id: string) => http.post<Commitment>(`/commitments/${id}/activate`),
  cancel: (id: string) => http.post<Commitment>(`/commitments/${id}/cancel`),
  funding: (id: string) => http.get<FundingSummary>(`/commitments/${id}/funding`),
  audit: (id: string) => http.get<AuditEntry[]>(`/commitments/${id}/audit`),
  /** Admin only: expire triggered commitments past their deadline. */
  expireOverdue: () => http.post<{ expired: number } | unknown>('/commitments/expire-overdue'),
}
