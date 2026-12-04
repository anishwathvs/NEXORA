import { http } from './client'
import type {
  AuditEntry,
  EscrowRecord,
  EscrowRecordStatus,
  EventType,
  ExecutionDetail,
  ExecutionListItem,
  ExecutionStatus,
  HealthResponse,
  Notification,
  Overview,
  Page,
  RiskAssessment,
  RiskBatch,
  Severity,
  SimulationResult,
} from './types'

export const overviewApi = {
  get: () => http.get<Overview>('/overview'),
}

export const riskApi = {
  project: (id: string) => http.get<RiskAssessment>(`/projects/${id}/risk`),
  batch: (ids: string[]) => http.get<RiskBatch>('/risk/projects', { ids: ids.join(',') }),
}

export const simulationsApi = {
  incident: (body: {
    projectId: string
    eventType: EventType
    severity: Severity
    version?: string
    previousVersion?: string
    maxDepth?: number
    includeCascade?: boolean
  }) => http.post<SimulationResult>('/simulations/incidents', body),
}

export const executionsApi = {
  list: (q: { commitmentId?: string; projectId?: string; status?: ExecutionStatus; skip?: number; take?: number } = {}) =>
    http.get<Page<ExecutionListItem>>('/executions', q),
  get: (id: string) => http.get<ExecutionDetail>(`/executions/${id}`),
}

export const escrowApi = {
  /** Records a sent deposit transaction; it counts only after on-chain confirmation. */
  recordDeposit: (body: { commitmentId: string; amount: string; txHash: string; fromAddress: string }) =>
    http.post<EscrowRecord>('/escrow/deposits', body),
  list: (q: { commitmentId?: string; status?: EscrowRecordStatus; skip?: number; take?: number } = {}) =>
    http.get<Page<EscrowRecord>>('/escrow', q),
}

export const notificationsApi = {
  list: (q: { unreadOnly?: boolean; skip?: number; take?: number } = {}) => http.get<Page<Notification>>('/notifications', q),
  read: (id: string) => http.patch<Notification>(`/notifications/${id}/read`, {}),
  readAll: () => http.post<{ updated: number }>('/notifications/read-all'),
}

export const auditApi = {
  list: (entityType: string, entityId: string) => http.get<AuditEntry[]>('/audit', { entityType, entityId }),
}

export const healthApi = {
  get: () => http.get<HealthResponse>('/health'),
}
