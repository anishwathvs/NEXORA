import { http } from './client'
import type { Dependency, DependencyType, GraphData, Page } from './types'

export const dependenciesApi = {
  list: (q: { projectId?: string; direction?: 'upstream' | 'downstream' | 'both'; skip?: number; take?: number } = {}) =>
    http.get<Page<Dependency>>('/dependencies', q),
  graph: (q: { rootProjectId?: string; depth?: number; direction?: 'upstream' | 'downstream' | 'both' } = {}) =>
    http.get<GraphData>('/dependencies/graph', q),
  create: (body: {
    upstreamProjectId: string
    downstreamProjectId: string
    versionRange?: string
    dependencyType?: DependencyType
  }) => http.post<Dependency>('/dependencies', body),
  remove: (id: string) => http.delete<{ removed: true }>(`/dependencies/${id}`),
}
