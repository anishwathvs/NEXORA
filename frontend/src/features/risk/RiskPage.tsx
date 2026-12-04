import { useQuery } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router-dom'
import { Meter } from '../../components/charts/Meter'
import { RiskScore } from '../../components/charts/RiskGauge'
import { QueryView } from '../../components/QueryView'
import {
  Badge,
  ButtonLink,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  FundingStatusBadge,
  LoadingRows,
  PageHeader,
  Select,
  SeverityBadge,
} from '../../components/ui'
import { commitmentsApi } from '../../lib/api/commitments'
import { dependenciesApi } from '../../lib/api/dependencies'
import { riskApi } from '../../lib/api/misc'
import { queryKeys } from '../../lib/api/queryKeys'
import type { RiskAssessment, RiskFactor, RiskFactorKey } from '../../lib/api/types'
import { useAuth } from '../../lib/auth/context'
import { formatAmount, formatDate, formatDateTime, humanize } from '../../lib/format'
import { useDocumentTitle, useProjectOptions } from '../../lib/hooks'

const FACTOR_LABEL: Record<RiskFactorKey, string> = {
  activeIncidents: 'Active upstream incidents',
  commitmentCoverage: 'Dependencies without commitments',
  escrowFunding: 'Unfunded escrow',
  deadlinePressure: 'Deadline pressure',
  dependencyExposure: 'Dependency exposure',
}

export function RiskPage() {
  useDocumentTitle('Risk radar')
  const { user } = useAuth()
  const projects = useProjectOptions()
  const [params, setParams] = useSearchParams()
  const fallback = user?.maintainerships[0]?.project.id ?? projects.data?.items[0]?.id ?? ''
  const projectId = params.get('project') ?? fallback

  const risk = useQuery({ queryKey: queryKeys.risk.project(projectId), queryFn: () => riskApi.project(projectId), enabled: Boolean(projectId) })

  return (
    <>
      <PageHeader
        title="Risk radar"
        description="Scores are computed by the server from live records. Each factor shows its weight, how much it contributes and why."
        actions={
          <Select aria-label="Project" className="w-64" value={projectId} onChange={(e) => setParams({ project: e.target.value })}>
            {!projectId ? <option value="">Select a project…</option> : null}
            {(projects.data?.items ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        }
      />
      {!projectId ? (
        <Card>
          <EmptyState icon="risk" title="No project selected" description="Register or select a project to assess its dependency risk." />
        </Card>
      ) : (
        <QueryView query={risk}>{(r) => <RiskView r={r} />}</QueryView>
      )}
    </>
  )
}

function RiskView({ r }: { r: RiskAssessment }) {
  const evidence = (key: RiskFactorKey) => r.factors.find((f) => f.key === key)?.evidence ?? {}
  const uncovered = new Set((evidence('commitmentCoverage').uncoveredDependencyIds as string[] | undefined) ?? [])
  const unresolved = new Set((evidence('activeIncidents').unresolvedEventIds as string[] | undefined) ?? [])
  const atRisk = new Set((evidence('deadlinePressure').atRiskCommitmentIds as string[] | undefined) ?? [])

  return (
    <div className="space-y-6">
      <div className="grid gap-6 xl:grid-cols-3">
        <Card>
          <CardHeader
            title={r.project.name}
            description={`Assessed ${formatDateTime(r.assessedAt)} · ${r.windowDays}-day incident window`}
            actions={<ButtonLink size="sm" variant="ghost" to={`/projects/${r.project.id}`}>Project</ButtonLink>}
          />
          <CardBody>
            <RiskScore score={r.score} level={r.level} size="lg" />
            <dl className="mt-6 grid grid-cols-2 gap-4 border-t border-line pt-4 text-[13px]">
              <div>
                <dt className="text-xs text-ink-muted">Upstream projects (transitive)</dt>
                <dd className="mt-0.5 text-lg font-semibold text-ink">{r.context.upstreamProjects}</dd>
              </div>
              <div>
                <dt className="text-xs text-ink-muted">Downstream dependents</dt>
                <dd className="mt-0.5 text-lg font-semibold text-ink">{r.context.downstreamDependents}</dd>
              </div>
            </dl>
          </CardBody>
        </Card>
        <Card className="xl:col-span-2">
          <CardHeader title="Score breakdown" description="Contribution of each factor, out of its weight. The contributions add up to the score." />
          <ul className="divide-y divide-line">
            {r.factors.map((f) => (
              <FactorRow key={f.key} f={f} />
            ))}
          </ul>
        </Card>
      </div>

      <div className="grid gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader title="Upstream incidents" description={`Breaking changes, advisories, deprecations and abandonment in the last ${r.windowDays} days`} />
          {r.context.incidents.length === 0 ? (
            <EmptyState icon="shield" title="No incidents in the window" />
          ) : (
            <ul className="divide-y divide-line">
              {r.context.incidents.map((i) => (
                <li key={i.id}>
                  <Link to={`/events/${i.id}`} className="flex items-center gap-3 px-5 py-3 hover:bg-surface-muted/70">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-ink">{i.title}</span>
                      <span className="block text-xs text-ink-muted">
                        {humanize(i.type)} · {formatDate(i.occurredAt)}
                      </span>
                    </span>
                    <SeverityBadge value={i.severity} />
                    <Badge tone={unresolved.has(i.id) ? 'warning' : 'success'}>{unresolved.has(i.id) ? 'Unresolved' : 'Resolved'}</Badge>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <DependencyCoverage projectId={r.project.id} uncovered={uncovered} />
      </div>
      <OpenCommitments projectId={r.project.id} atRisk={atRisk} />
    </div>
  )
}

function FactorRow({ f }: { f: RiskFactor }) {
  const tone = f.value >= 0.75 ? 'danger' : f.value >= 0.5 ? 'serious' : f.value > 0 ? 'blue' : 'success'
  return (
    <li className="px-5 py-4">
      <div className="flex items-baseline justify-between gap-4">
        <p className="text-[13px] font-medium text-ink">{FACTOR_LABEL[f.key]}</p>
        <p className="text-[13px] text-ink-muted tabular">
          <span className="font-semibold text-ink">{f.contribution}</span> / {f.weight} pts
        </p>
      </div>
      <Meter className="mt-2" value={f.contribution} max={f.weight} tone={tone} label={`${FACTOR_LABEL[f.key]}: ${f.contribution} of ${f.weight} points`} />
      <p className="mt-2 text-xs text-ink-muted">{f.explanation}</p>
    </li>
  )
}

function DependencyCoverage({ projectId, uncovered }: { projectId: string; uncovered: Set<string> }) {
  const q = { projectId, direction: 'upstream' as const, take: 100 }
  const deps = useQuery({ queryKey: queryKeys.dependencies.list(q), queryFn: () => dependenciesApi.list(q) })
  return (
    <Card>
      <CardHeader title="Direct dependencies" description="Coverage by open commitments, as reported by the server" />
      <QueryView query={deps} loading={<LoadingRows rows={3} />}>
        {(page) =>
          page.items.length === 0 ? (
            <EmptyState icon="graph" title="No upstream dependencies declared" />
          ) : (
            <ul className="divide-y divide-line">
              {page.items.map((d) => (
                <li key={d.id} className="flex items-center gap-3 px-5 py-3">
                  <Link to={`/projects/${d.upstreamProject.id}`} className="min-w-0 flex-1 text-[13px] font-medium text-ink hover:text-primary-700">
                    {d.upstreamProject.name}
                    <span className="block text-xs font-normal text-ink-muted">{d.versionRange ?? 'any version'}</span>
                  </Link>
                  <Badge tone={uncovered.has(d.id) ? 'warning' : 'success'} dot>
                    {uncovered.has(d.id) ? 'No open commitment' : 'Covered'}
                  </Badge>
                </li>
              ))}
            </ul>
          )
        }
      </QueryView>
    </Card>
  )
}

function OpenCommitments({ projectId, atRisk }: { projectId: string; atRisk: Set<string> }) {
  const q = { projectId, role: 'downstream' as const, take: 50 }
  const list = useQuery({ queryKey: queryKeys.commitments.list(q), queryFn: () => commitmentsApi.list(q) })
  return (
    <Card>
      <CardHeader title="Commitments funding this project" description="Escrow funding and deadline pressure" />
      <QueryView query={list} loading={<LoadingRows rows={3} />}>
        {(page) => {
          const open = page.items.filter((c) => !['EXECUTED', 'EXPIRED', 'CANCELLED', 'DRAFT'].includes(c.status))
          return open.length === 0 ? (
            <EmptyState icon="commitments" title="No open commitments fund this project" />
          ) : (
            <ul className="divide-y divide-line">
              {open.map((c) => (
                <li key={c.id}>
                  <Link to={`/commitments/${c.id}`} className="grid gap-2 px-5 py-3 hover:bg-surface-muted/70 sm:grid-cols-[1fr_200px_auto] sm:items-center">
                    <span className="min-w-0">
                      <span className="block truncate text-[13px] font-medium text-ink">{c.title}</span>
                      <span className="block text-xs text-ink-muted">
                        {c.deadlineAt ? `Deadline ${formatDate(c.deadlineAt)}` : `${c.deadlineDays} days after trigger`}
                        {atRisk.has(c.id) ? <Badge tone="danger" className="ml-2">Deadline at risk</Badge> : null}
                      </span>
                    </span>
                    <span>
                      <span className="block text-right text-xs text-ink-muted tabular">
                        {formatAmount(c.fundedAmount)} / {formatAmount(c.amount, c.tokenSymbol)}
                      </span>
                      <Meter className="mt-1" tone="teal" value={Number(c.fundedAmount)} max={Number(c.amount)} label="Confirmed funding" />
                    </span>
                    <FundingStatusBadge value={c.fundingStatus} />
                  </Link>
                </li>
              ))}
            </ul>
          )
        }}
      </QueryView>
    </Card>
  )
}
