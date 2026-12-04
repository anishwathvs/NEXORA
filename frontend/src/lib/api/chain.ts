import { http } from './client'
import type {
  ChainConfig,
  ChainStatus,
  EventVerificationStatus,
  FaucetResult,
  OnchainActivity,
  RegistrationPlan,
  ReleaseApprovalInfo,
  ReleasePackage,
} from './types'

export const chainApi = {
  config: () => http.get<ChainConfig>('/chain/config'),
  status: () => http.get<ChainStatus>('/chain/status'),
  faucet: () => http.post<FaucetResult>('/chain/faucet'),
  registration: (commitmentId: string, parentCommitmentId?: string, parentMilestone = 0) =>
    http.get<RegistrationPlan>(`/chain/commitments/${commitmentId}/registration`, {
      parentCommitmentId,
      parentMilestone: parentMilestone ? String(parentMilestone) : undefined,
    }),
  activity: (commitmentId: string) => http.get<OnchainActivity>(`/chain/commitments/${commitmentId}/activity`),
  releaseApproval: (migrationPrId: string) =>
    http.get<ReleaseApprovalInfo>(`/chain/migrations/${migrationPrId}/release-approval`),
  addReleaseSignature: (migrationPrId: string, signature: string) =>
    http.post<unknown>(`/chain/migrations/${migrationPrId}/release-signature`, { signature }),
  releasePackage: (executionId: string) => http.get<ReleasePackage>(`/chain/executions/${executionId}/release-package`),
  verifyEvent: (eventId: string) =>
    http.post<{ status: EventVerificationStatus; detail: string | null }>(`/chain/events/${eventId}/verify`),
}
