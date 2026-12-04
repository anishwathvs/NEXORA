import { http } from './client'
import type {
  Approval,
  ApprovalDecision,
  MigrationDetail,
  MigrationListItem,
  MigrationPR,
  Page,
  PrReviewStatus,
  ReviewEligibility,
} from './types'

export interface MigrationQuery {
  commitmentId?: string
  projectId?: string
  reviewStatus?: PrReviewStatus
  reviewable?: boolean
  mine?: boolean
  skip?: number
  take?: number
}

export const migrationsApi = {
  list: (q: MigrationQuery = {}) => http.get<Page<MigrationListItem>>('/migrations', { ...q }),
  get: (id: string) => http.get<MigrationDetail>(`/migrations/${id}`),
  submit: (commitmentId: string, body: { prUrl: string; title?: string; notes?: string; milestoneIndex?: number }) =>
    http.post<MigrationPR>(`/commitments/${commitmentId}/migrations`, body),
  refreshMetadata: (id: string) => http.post<MigrationPR>(`/migrations/${id}/refresh-metadata`),
  approvals: (id: string) => http.get<Approval[]>(`/migrations/${id}/approvals`),
  eligibility: (id: string) => http.get<ReviewEligibility>(`/migrations/${id}/approvals/eligibility`),
  review: (id: string, body: { decision: ApprovalDecision; comment?: string; releaseSignature?: string }) =>
    http.post<unknown>(`/migrations/${id}/approvals`, body),
}
