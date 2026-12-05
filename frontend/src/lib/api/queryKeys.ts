/** React Query keys. Invalidating a prefix (e.g. ['commitments']) refreshes every view of it. */
export const queryKeys = {
  overview: ['overview'] as const,
  projects: {
    all: ['projects'] as const,
    list: (q: object) => ['projects', 'list', q] as const,
    detail: (id: string) => ['projects', 'detail', id] as const,
    webhook: (id: string) => ['projects', 'webhook', id] as const,
    repository: (id: string) => ['projects', 'repository', id] as const,
  },
  dependencies: {
    all: ['dependencies'] as const,
    list: (q: object) => ['dependencies', 'list', q] as const,
    graph: (q: object) => ['dependencies', 'graph', q] as const,
  },
  commitments: {
    all: ['commitments'] as const,
    list: (q: object) => ['commitments', 'list', q] as const,
    detail: (id: string) => ['commitments', 'detail', id] as const,
    funding: (id: string) => ['commitments', 'funding', id] as const,
    audit: (id: string) => ['commitments', 'audit', id] as const,
    journey: (id: string) => ['commitments', 'journey', id] as const,
  },
  risk: {
    all: ['risk'] as const,
    project: (id: string) => ['risk', 'project', id] as const,
    batch: (ids: string[]) => ['risk', 'batch', [...ids].sort()] as const,
  },
  events: {
    all: ['events'] as const,
    list: (q: object) => ['events', 'list', q] as const,
    detail: (id: string) => ['events', 'detail', id] as const,
  },
  migrations: {
    all: ['migrations'] as const,
    list: (q: object) => ['migrations', 'list', q] as const,
    detail: (id: string) => ['migrations', 'detail', id] as const,
    eligibility: (id: string) => ['migrations', 'eligibility', id] as const,
  },
  executions: {
    all: ['executions'] as const,
    list: (q: object) => ['executions', 'list', q] as const,
    detail: (id: string) => ['executions', 'detail', id] as const,
  },
  escrow: { list: (q: object) => ['escrow', 'list', q] as const },
  notifications: {
    all: ['notifications'] as const,
    list: (q: object) => ['notifications', 'list', q] as const,
    unreadCount: ['notifications', 'unread-count'] as const,
  },
  audit: (entityType: string, id: string) => ['audit', entityType, id] as const,
  chain: {
    all: ['chain'] as const,
    config: ['chain', 'config'] as const,
    status: ['chain', 'status'] as const,
    activity: (commitmentId: string) => ['chain', 'activity', commitmentId] as const,
    registration: (commitmentId: string, parent?: string, parentMilestone = 0) =>
      ['chain', 'registration', commitmentId, parent ?? null, parentMilestone] as const,
    releaseApproval: (migrationPrId: string) => ['chain', 'release-approval', migrationPrId] as const,
    releasePackage: (executionId: string) => ['chain', 'release-package', executionId] as const,
    /** Wallet reads: token balance, allowance, escrow account. */
    wallet: ['chain', 'wallet'] as const,
  },
}
