import type { IconName } from '../components/ui'

export interface NavItem {
  to: string
  label: string
  icon: IconName
  description: string
}

export const navSections: { title: string; items: NavItem[] }[] = [
  {
    title: 'Overview',
    items: [
      { to: '/', label: 'Dashboard', icon: 'dashboard', description: 'Registry, commitments and activity at a glance' },
      { to: '/demo', label: 'Guided demo', icon: 'flask', description: 'Read-only walkthrough of a recorded chain of consequences' },
    ],
  },
  {
    title: 'Registry',
    items: [
      { to: '/projects', label: 'Projects', icon: 'projects', description: 'Open-source projects and maintainers' },
      { to: '/graph', label: 'Dependency graph', icon: 'graph', description: 'Upstream and downstream relationships' },
    ],
  },
  {
    title: 'Commitments',
    items: [
      { to: '/commitments', label: 'Commitment studio', icon: 'commitments', description: 'WHEN / IF / THEN funding agreements' },
      { to: '/risk', label: 'Risk radar', icon: 'risk', description: 'Explainable dependency risk scores' },
      { to: '/simulator', label: 'What-if simulator', icon: 'simulator', description: 'Read-only incident impact simulation' },
    ],
  },
  {
    title: 'Operations',
    items: [
      { to: '/events', label: 'Event monitor', icon: 'events', description: 'Upstream releases and incidents' },
      { to: '/migrations', label: 'Migration workspace', icon: 'migrations', description: 'Migration PRs for triggered commitments' },
      { to: '/reviews', label: 'Maintainer review', icon: 'review', description: 'Approve or reject submitted migrations' },
      { to: '/executions', label: 'Execution explorer', icon: 'executions', description: 'Settlements, escrow and chain reactions' },
    ],
  },
]
