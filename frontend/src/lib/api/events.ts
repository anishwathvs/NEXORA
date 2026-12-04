import { http } from './client'
import type { EventDetail, EventStatus, EventType, NexoraEvent, Page, Severity } from './types'

export interface RegisterEventBody {
  projectId: string
  type: Exclude<EventType, 'MIGRATION_COMPLETED'>
  severity: Severity
  title: string
  description?: string
  version?: string
  previousVersion?: string
  sourceUrl?: string
  externalId?: string
  source?: 'MANUAL' | 'GITHUB'
  process?: boolean
}

export const eventsApi = {
  list: (q: { projectId?: string; type?: EventType; status?: EventStatus; skip?: number; take?: number } = {}) =>
    http.get<Page<NexoraEvent>>('/events', q),
  get: (id: string) => http.get<EventDetail>(`/events/${id}`),
  register: (body: RegisterEventBody) => http.post<NexoraEvent>('/events', body),
  process: (id: string) => http.post<NexoraEvent>(`/events/${id}/process`),
}
