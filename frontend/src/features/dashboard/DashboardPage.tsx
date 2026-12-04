import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { Meter } from '../../components/charts/Meter'
import { RiskScore } from '../../components/charts/RiskGauge'
import { SegmentedBar, type Segment } from '../../components/charts/SegmentedBar'
import { StatTile } from '../../components/charts/StatTile'
import { QueryView } from '../../components/QueryView'
import {
  ButtonLink,
  Card,
  CardBody,
  CardHeader,
  CommitmentStatusBadge,
  EmptyState,
  EventSourceBadge,
  EventStatusBadge,
  ExecutionStatusBadge,
  FundingStatusBadge,
  LoadingRows,
  PageHeader,
  SeverityBadge,
  Skeleton,
} from '../../components/ui'
import { commitmentsApi } from '../../lib/api/commitments'
import { eventsApi } from '../../lib/api/events'
import { executionsApi, overviewApi, riskApi } from '../../lib/api/misc'
import { queryKeys } from '../../lib/api/queryKeys'
import type { CommitmentStatus, Overview } from '../../lib/api/types'
import { useAuth } from '../../lib/auth/context'
import { formatAmount, formatRelative, humanize } from '../../lib/format'
import { useDocumentTitle } from '../../lib/hooks'

const sum = (o: Partial<Record<string, number>>, keys: string[]) => keys.reduce((s, k) => s + (o[k] ?? 0), 0)

const IN_PROGRESS: CommitmentStatus[] = ['TRIGGERED', 'MIGRATION_SUBMITTED', 'APPROVED', 'EXECUTING']

function pipeline(o: Overview): Segment[] {
  const s = o.commitments.byStatus
  return [
    { key: 'draft', label: 'Draft', value: sum(s, ['DRAFT']), color: 'var(--color-ramp-1)', ink: 'dark' },
    { key: 'active', label: 'Active · awaiting trigger', value: sum(s, ['ACTIVE']), color: 'var(--color-ramp-2)', ink: 'light' },
    {
      key: 'progress',
      label: 'Triggered · in progress',
      value: sum(s, IN_PROGRESS),
      color: 'var(--color-ramp-3)',
      ink: 'light',
      detail: 'Triggered, migration submitted, approved or executing',
    },
    { key: 'done', label: 'Completed', value: sum(s, ['EXECUTED']), color: 'var(--color-ramp-4)', ink: 'light' },
    { key: 'closed', label: 'Expired or cancelled', value: sum(s, ['EXPIRED', 'CANCELLED']), color: 'var(--color-ramp-neutral)', ink: 'dark' },
  ]
}

export function DashboardPage() {
  useDocumentTitle('Dashboard')
  const { user } = useAuth()
  const overview = useQuery({ queryKey: queryKeys.overview, queryFn: overviewApi.get })

  return (
    <>
      <PageHeader
        title={`Welcome${user?.displayName ? `, ${user.displayName}` : ''}`}
        description="Live figures from the NEXORA registry. Every number on this page is read from stored records."
        actions={
          <>
            <ButtonLink to="/projects?register=1" icon="plus" variant="secondary">
              Register project
            </ButtonLink>
            <ButtonLink to="/commitments/new" icon="commitments" variant="primary">
              New commitment
            </ButtonLink>
          </>
        }
      />

      <QueryView
        query={overview}
        loading={
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-[118px] rounded-card" />
            ))}
          </div>
        }
      >
        {(o) => {
          const s = o.commitments.byStatus
          const activeCommitments = sum(s, ['ACTIVE', ...IN_PROGRESS])
          const pendingEvents = sum(o.events.byStatus, ['RECEIVED'])
          const pendingReviews = o.migrations.byReviewStatus.PENDING_REVIEW ?? 0
          const totalCommitments = Object.values(s).reduce((a, b) => a + (b ?? 0), 0)
          return (
            <div className="space-y-6">
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <StatTile
                  label="Registered projects"
                  value={o.projects.active}
                  icon="projects"
                  to="/projects"
                  detail={`${o.projects.maintainedByMe} maintained by you · ${o.projects.archived} archived`}
                />
                <StatTile label="Dependencies" value={o.dependencies.total} icon="graph" to="/graph" detail="Declared upstream → downstream edges" />
                <StatTile
                  label="Open commitments"
                  value={activeCommitments}
                  icon="commitments"
                  to="/commitments"
                  detail={`${sum(s, IN_PROGRESS)} triggered and in progress`}
                />
                <StatTile
                  label="Awaiting action"
                  value={pendingEvents + pendingReviews}
                  icon="events"
                  detail={`${pendingEvents} unprocessed event(s) · ${pendingReviews} migration(s) to review`}
                />
              </div>

              <div className="grid gap-6 xl:grid-cols-3">
                <Card className="xl:col-span-2">
                  <CardHeader title="Commitment pipeline" description={`${totalCommitments} commitment(s) by lifecycle stage`} />
                  <CardBody>
                    {totalCommitments === 0 ? (
                      <EmptyState
                        icon="commitments"
                        title="No commitments yet"
                        description="Create a WHEN / IF / THEN commitment to fund a downstream migration when an upstream event occurs."
                        action={<ButtonLink to="/commitments/new" variant="primary" icon="plus">New commitment</ButtonLink>}
                      />
                    ) : (
                      <SegmentedBar label="Commitments by lifecycle stage" segments={pipeline(o)} />
                    )}
                  </CardBody>
                </Card>
                <EscrowCard overview={o} />
              </div>
            </div>
          )
        }}
      </QueryView>

      <div className="mt-6 grid gap-6 xl:grid-cols-2">
        <MyRiskCard />
        <ActiveCommitmentsCard />
        <RecentEventsCard />
        <RecentExecutionsCard />
      </div>
    </>
  )
}

function EscrowCard({ overview }: { overview: Overview }) {
  return (
    <Card>
      <CardHeader title="Escrow funding" description="Confirmed on-chain deposits against committed amounts" />
      <CardBody>
        {overview.escrow.length === 0 ? (
          <p className="py-6 text-center text-[13px] text-ink-muted">No open commitments hold funding yet.</p>
        ) : (
          <ul className="space-y-5">
            {overview.escrow.map((e) => {
              const committed = Number(e.committed)
              const funded = Number(e.confirmedFunded)
              return (
                <li key={e.tokenSymbol}>
                  <div className="flex items-baseline justify-between text-[13px]">
                    <span className="font-medium text-ink">{e.tokenSymbol}</span>
                    <span className="text-ink-muted tabular">
                      <span className="font-medium text-ink">{formatAmount(e.confirmedFunded)}</span> / {formatAmount(e.committed)}
                    </span>
                  </div>
                  {committed > 0 ? <Meter className="mt-2" tone="teal" value={funded} max={committed} label={`${e.tokenSymbol} confirmed funding`} /> : null}
                  <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4" data-testid={`escrow-balances-${e.tokenSymbol}`}>
                    {(
                      [
                        ['Released', e.released],
                        ['Locked', e.locked],
                        ['Refunded', e.refunded],
                        ['Pending', e.pending],
                      ] as const
                    ).map(([label, value]) => (
                      <div key={label} className="flex justify-between gap-2 sm:block">
                        <dt className="text-ink-muted">{label}</dt>
                        <dd className="font-medium text-ink tabular">{formatAmount(value)}</dd>
                      </div>
                    ))}
                  </dl>
                  <p className="mt-1.5 text-xs text-ink-muted">{e.commitments} open commitment(s)</p>
                </li>
              )
            })}
          </ul>
        )}
        <p className="mt-5 border-t border-line pt-3 text-xs text-ink-muted">
          Funded, released and refunded amounts come from confirmed on-chain transactions only. Locked is held for milestones still pending or open; pending deposits await
          on-chain confirmation and are not counted as funded.
        </p>
      </CardBody>
    </Card>
  )
}

function MyRiskCard() {
  const { user } = useAuth()
  const ids = (user?.maintainerships ?? []).map((m) => m.project.id).slice(0, 50)
  const names = new Map((user?.maintainerships ?? []).map((m) => [m.project.id, m.project]))
  const risk = useQuery({ queryKey: queryKeys.risk.batch(ids), queryFn: () => riskApi.batch(ids), enabled: ids.length > 0 })

  return (
    <Card>
      <CardHeader title="Risk of your projects" description="Backend Risk Radar scores (0–100)" actions={<ButtonLink to="/risk" size="sm" variant="ghost">Open radar</ButtonLink>} />
      {ids.length === 0 ? (
        <EmptyState icon="risk" title="You maintain no projects" description="Register a project to see its dependency risk." />
      ) : (
        <QueryView query={risk}>
          {(data) => (
            <ul className="divide-y divide-line">
              {[...data.items]
                .sort((a, b) => b.score - a.score)
                .map((r) => (
                  <li key={r.projectId}>
                    <Link to={`/risk?project=${r.projectId}`} className="flex items-center gap-4 px-5 py-3 hover:bg-surface-muted/70">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-medium text-ink">{names.get(r.projectId)?.name}</span>
                        <span className="block truncate text-xs text-ink-muted">{names.get(r.projectId)?.githubFullName}</span>
                      </span>
                      <span className="w-48">
                        <RiskScore score={r.score} level={r.level} size="sm" />
                      </span>
                    </Link>
                  </li>
                ))}
            </ul>
          )}
        </QueryView>
      )}
    </Card>
  )
}

function ActiveCommitmentsCard() {
  const q = { mine: true, take: 6 }
  const list = useQuery({ queryKey: queryKeys.commitments.list(q), queryFn: () => commitmentsApi.list(q) })
  return (
    <Card>
      <CardHeader title="Your commitments" description="Involving projects you maintain" actions={<ButtonLink to="/commitments" size="sm" variant="ghost">View all</ButtonLink>} />
      <QueryView query={list} loading={<LoadingRows rows={3} />}>
        {(page) =>
          page.items.length === 0 ? (
            <EmptyState icon="commitments" title="No commitments involve your projects" />
          ) : (
            <ul className="divide-y divide-line">
              {page.items.map((c) => (
                <li key={c.id}>
                  <Link to={`/commitments/${c.id}`} className="flex items-center gap-3 px-5 py-3 hover:bg-surface-muted/70">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-ink">{c.title}</span>
                      <span className="block truncate text-xs text-ink-muted">
                        {c.upstreamProject.name} → {c.downstreamProject.name} · {formatAmount(c.amount, c.tokenSymbol)}
                      </span>
                    </span>
                    <span className="flex shrink-0 flex-col items-end gap-1">
                      <CommitmentStatusBadge value={c.status} />
                      <FundingStatusBadge value={c.fundingStatus} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )
        }
      </QueryView>
    </Card>
  )
}

function RecentEventsCard() {
  const q = { take: 6 }
  const list = useQuery({ queryKey: queryKeys.events.list(q), queryFn: () => eventsApi.list(q) })
  return (
    <Card>
      <CardHeader title="Recent events" actions={<ButtonLink to="/events" size="sm" variant="ghost">Event monitor</ButtonLink>} />
      <QueryView query={list} loading={<LoadingRows rows={3} />}>
        {(page) =>
          page.items.length === 0 ? (
            <EmptyState icon="events" title="No events registered" />
          ) : (
            <ul className="divide-y divide-line">
              {page.items.map((e) => (
                <li key={e.id}>
                  <Link to={`/events/${e.id}`} className="flex items-center gap-3 px-5 py-3 hover:bg-surface-muted/70">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-ink">{e.title}</span>
                      <span className="block truncate text-xs text-ink-muted">
                        {humanize(e.type)} · {e.project.name} · {formatRelative(e.occurredAt)}
                      </span>
                    </span>
                    <span className="flex shrink-0 flex-wrap justify-end gap-1">
                      <SeverityBadge value={e.severity} />
                      {e.source === 'MANUAL' ? <EventSourceBadge value={e.source} /> : null}
                      <EventStatusBadge value={e.status} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )
        }
      </QueryView>
    </Card>
  )
}

function RecentExecutionsCard() {
  const q = { take: 6 }
  const list = useQuery({ queryKey: queryKeys.executions.list(q), queryFn: () => executionsApi.list(q) })
  return (
    <Card>
      <CardHeader title="Recent executions" actions={<ButtonLink to="/executions" size="sm" variant="ghost">Explorer</ButtonLink>} />
      <QueryView query={list} loading={<LoadingRows rows={3} />}>
        {(page) =>
          page.items.length === 0 ? (
            <EmptyState icon="executions" title="No executions yet" description="Executions are created when a migration reaches its required approvals." />
          ) : (
            <ul className="divide-y divide-line">
              {page.items.map((x) => (
                <li key={x.id}>
                  <Link to={`/executions/${x.id}`} className="flex items-center gap-3 px-5 py-3 hover:bg-surface-muted/70">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-ink">{x.commitment.title}</span>
                      <span className="block text-xs text-ink-muted">
                        {formatAmount(x.amount, x.tokenSymbol)} · {formatRelative(x.createdAt)}
                      </span>
                    </span>
                    <ExecutionStatusBadge value={x.status} />
                  </Link>
                </li>
              ))}
            </ul>
          )
        }
      </QueryView>
    </Card>
  )
}
