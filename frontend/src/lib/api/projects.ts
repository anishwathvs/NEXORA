import { http } from './client'
import type {
  Ecosystem,
  Maintainer,
  OwnershipMethod,
  OwnershipStatus,
  Page,
  ProjectDetail,
  ProjectListItem,
  Project,
  RepositoryCheckStatus,
} from './types'

export interface ProjectQuery {
  search?: string
  ecosystem?: Ecosystem
  status?: 'ACTIVE' | 'ARCHIVED'
  mine?: boolean
  skip?: number
  take?: number
}

export interface RegisterProjectBody {
  repositoryUrl: string
  name?: string
  description?: string
  ecosystem?: Ecosystem
  packageName?: string
  homepageUrl?: string
  payoutAddress?: string
}

export type UpdateProjectBody = Partial<{
  name: string
  description: string | null
  ecosystem: Ecosystem
  packageName: string | null
  homepageUrl: string | null
  payoutAddress: string | null
}>

export const projectsApi = {
  list: (q: ProjectQuery = {}, signal?: AbortSignal) => http.get<Page<ProjectListItem>>('/projects', { ...q }, signal),
  get: (id: string) => http.get<ProjectDetail>(`/projects/${id}`),
  register: (body: RegisterProjectBody) => http.post<Project>('/projects', body),
  update: (id: string, body: UpdateProjectBody) => http.patch<Project>(`/projects/${id}`, body),
  archive: (id: string) => http.delete<Project>(`/projects/${id}`),
  addMaintainer: (id: string, walletAddress: string) =>
    http.post<Maintainer>(`/projects/${id}/maintainers`, { walletAddress }),
  removeMaintainer: (id: string, userId: string) =>
    http.delete<{ removed: true }>(`/projects/${id}/maintainers/${userId}`),
  webhook: (id: string) => http.get<WebhookSettings>(`/projects/${id}/webhook`),
  rotateWebhookSecret: (id: string) => http.post<WebhookSettings>(`/projects/${id}/webhook/rotate-secret`),
  repository: (id: string) => http.get<RepositoryVerification>(`/projects/${id}/repository`),
  checkRepository: (id: string) => http.post<RepositoryVerification>(`/projects/${id}/repository/check`),
  verifyOwnership: (id: string) => http.post<RepositoryVerification>(`/projects/${id}/ownership/verify`),
}

/** Repository and ownership evidence for a project (maintainers only). */
export interface RepositoryVerification {
  projectId: string
  repository: {
    status: RepositoryCheckStatus
    githubRepoId: string | null
    private: boolean | null
    archived: boolean | null
    defaultBranch: string | null
    checkedAt: string | null
    detail: string | null
  }
  ownership: { status: OwnershipStatus; method: OwnershipMethod | null; verifiedAt: string | null; detail: string | null }
  /** Present on GET only. */
  instructions?: { file: string; line: string; branch: string | null }
}

export interface WebhookDeliveryItem {
  deliveryId: string
  eventName: string
  action: string | null
  status: 'PROCESSED' | 'IGNORED' | 'FAILED'
  detail: string | null
  eventId: string | null
  attempts: number
  receivedAt: string
}

/** GitHub webhook settings for a project's repository (maintainers only). */
export interface WebhookSettings {
  enabled: boolean
  path: string
  contentType: string
  events: string[]
  secret: string | null
  /** Increases each time a maintainer rotates the secret. */
  secretVersion: number
  deliveries: WebhookDeliveryItem[]
}
