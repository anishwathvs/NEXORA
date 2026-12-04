import type { IconName } from '../components/ui'

export type ModuleGroup = 'Overview' | 'Coordinate' | 'Operate' | 'Analyze'

export interface AppModule {
  /** Stable identifier, also used as the route segment. */
  id: string
  path: string
  label: string
  description: string
  icon: IconName
  group: ModuleGroup
}

/**
 * Registry of NEXORA frontend modules. Navigation and routes are generated
 * from this list; each module gets its own feature folder when implemented.
 */
export const APP_MODULES: readonly AppModule[] = [
  {
    id: 'dashboard',
    path: '/',
    label: 'Dashboard',
    description: 'System status and an overview of commitments, escrow and recent dependency events.',
    icon: 'dashboard',
    group: 'Overview',
  },
  {
    id: 'projects',
    path: '/projects',
    label: 'Project Registry',
    description: 'Register open-source projects, their repositories, maintainers and payout wallets.',
    icon: 'registry',
    group: 'Coordinate',
  },
  {
    id: 'dependency-graph',
    path: '/dependency-graph',
    label: 'Dependency Graph',
    description: 'Explore upstream and downstream relationships between registered projects.',
    icon: 'graph',
    group: 'Coordinate',
  },
  {
    id: 'commitments',
    path: '/commitments',
    label: 'Commitment Studio',
    description: 'Define economic commitments that activate when an upstream dependency event occurs.',
    icon: 'commitment',
    group: 'Coordinate',
  },
  {
    id: 'escrow',
    path: '/escrow',
    label: 'Escrow Manager',
    description: 'Fund, monitor and release escrow held by the EscrowManager contract on Polygon Amoy.',
    icon: 'escrow',
    group: 'Coordinate',
  },
  {
    id: 'events',
    path: '/events',
    label: 'Event Monitor',
    description: 'Follow upstream releases, breaking changes and advisories as they are ingested.',
    icon: 'events',
    group: 'Operate',
  },
  {
    id: 'migrations',
    path: '/migrations',
    label: 'Migration Workspace',
    description: 'Track the downstream migration work triggered by upstream dependency events.',
    icon: 'migration',
    group: 'Operate',
  },
  {
    id: 'reviews',
    path: '/reviews',
    label: 'Maintainer Review',
    description: 'Review and approve completed migration work before commitments settle.',
    icon: 'review',
    group: 'Operate',
  },
  {
    id: 'executions',
    path: '/executions',
    label: 'Execution Explorer',
    description: 'Inspect commitment executions and their on-chain transactions.',
    icon: 'execution',
    group: 'Analyze',
  },
  {
    id: 'simulator',
    path: '/simulator',
    label: 'Incident Simulator',
    description: 'Simulate an upstream incident and preview the resulting chain reaction.',
    icon: 'simulator',
    group: 'Analyze',
  },
]

export const MODULE_GROUPS: readonly ModuleGroup[] = ['Overview', 'Coordinate', 'Operate', 'Analyze']
