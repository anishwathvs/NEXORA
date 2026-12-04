import { Link } from 'react-router-dom'
import { APP_MODULES } from '../app/modules'
import {
  Badge,
  Button,
  Card,
  CardBody,
  CardDescription,
  CardHeader,
  CardTitle,
  Icon,
  PageHeader,
  StatusDot,
} from '../components/ui'
import { config } from '../lib/config'
import { useBackendHealth, type BackendHealthState } from '../lib/useBackendHealth'

function SystemStatusCard({ state, onRefresh }: { state: BackendHealthState; onRefresh: () => void }) {
  const api =
    state.kind === 'loading'
      ? { tone: 'neutral' as const, label: 'Checking…' }
      : state.kind === 'online'
        ? { tone: 'success' as const, label: 'Online' }
        : { tone: 'danger' as const, label: 'Unreachable' }

  const db =
    state.kind !== 'online'
      ? { tone: 'neutral' as const, label: 'Unknown' }
      : !state.data.database.configured
        ? { tone: 'warning' as const, label: 'Not configured' }
        : state.data.database.reachable
          ? { tone: 'success' as const, label: 'Connected' }
          : { tone: 'danger' as const, label: 'Unreachable' }

  const rows = [
    { name: 'REST API', detail: config.apiBaseUrl, ...api },
    { name: 'PostgreSQL', detail: 'via Prisma', ...db },
    { name: 'Contracts', detail: `chain id ${config.chainId}`, tone: 'neutral' as const, label: 'Not deployed' },
  ]

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>System status</CardTitle>
          <CardDescription>Live health of the services this frontend depends on.</CardDescription>
        </div>
        <Button variant="ghost" size="sm" onClick={onRefresh} aria-label="Refresh status">
          <Icon name="refresh" size={16} />
        </Button>
      </CardHeader>
      <CardBody>
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface-raised">
          {rows.map((row) => (
            <li key={row.name} className="flex items-center justify-between gap-4 px-4 py-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-fg">{row.name}</p>
                <p className="truncate font-mono text-xs text-fg-subtle">{row.detail}</p>
              </div>
              <span className="flex shrink-0 items-center gap-2 text-sm text-fg-muted">
                <StatusDot tone={row.tone} />
                {row.label}
              </span>
            </li>
          ))}
        </ul>
        {state.kind === 'offline' && (
          <p className="mt-3 text-xs text-fg-subtle">
            Start the backend with <code className="font-mono text-fg-muted">npm run dev:backend</code> from the
            repository root.
          </p>
        )}
      </CardBody>
    </Card>
  )
}

export function DashboardPage() {
  const { state, refresh } = useBackendHealth()
  const modules = APP_MODULES.filter((m) => m.id !== 'dashboard')

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Overview"
        title="Dashboard"
        description="NEXORA coordinates economic commitments between open-source projects when upstream dependency events occur."
      />

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="lg:col-span-1">
          <SystemStatusCard state={state} onRefresh={() => void refresh()} />
        </div>
        <Card className="lg:col-span-2">
          <CardHeader>
            <div>
              <CardTitle>Modules</CardTitle>
              <CardDescription>The workspace areas planned for NEXORA.</CardDescription>
            </div>
            <Badge tone="primary">{modules.length} planned</Badge>
          </CardHeader>
          <CardBody className="grid gap-3 sm:grid-cols-2">
            {modules.map((module) => (
              <Link
                key={module.id}
                to={module.path}
                className="group flex gap-3 rounded-lg border border-line bg-surface-raised p-4 transition-colors hover:border-primary-500/40 hover:bg-surface-hover"
              >
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-line bg-surface text-accent-400">
                  <Icon name={module.icon} />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-fg group-hover:text-primary-300">{module.label}</span>
                  <span className="mt-0.5 line-clamp-2 block text-xs leading-relaxed text-fg-muted">
                    {module.description}
                  </span>
                </span>
              </Link>
            ))}
          </CardBody>
        </Card>
      </div>
    </div>
  )
}
