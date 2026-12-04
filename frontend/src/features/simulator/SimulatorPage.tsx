import { useMutation } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ChecksList } from '../../components/ChecksList'
import { MutationError } from '../../components/MutationError'
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  Checkbox,
  CommitmentStatusBadge,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Select,
  Table,
  type Column,
} from '../../components/ui'
import { simulationsApi } from '../../lib/api/misc'
import type { EventType, Severity, SimulationResult } from '../../lib/api/types'
import { formatAmount, formatCount, humanize } from '../../lib/format'
import { useDocumentTitle, useProjectOptions } from '../../lib/hooks'

const INCIDENTS: { value: EventType; label: string }[] = [
  { value: 'BREAKING_CHANGE', label: 'Breaking change' },
  { value: 'SECURITY_ADVISORY', label: 'Security vulnerability' },
  { value: 'RELEASE', label: 'Release' },
  { value: 'DEPRECATION', label: 'Deprecation' },
  { value: 'MAINTAINER_ABANDONMENT', label: 'Maintainer abandonment' },
]
const SEVERITIES: Severity[] = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']

export function SimulatorPage() {
  useDocumentTitle('What-if simulator')
  const projects = useProjectOptions()
  const [f, setF] = useState({
    projectId: '',
    eventType: 'BREAKING_CHANGE' as EventType,
    severity: 'HIGH' as Severity,
    previousVersion: '',
    version: '',
    maxDepth: '5',
    includeCascade: true,
  })
  const [err, setErr] = useState<string | null>(null)
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }))
  const run = useMutation({ mutationFn: simulationsApi.incident })
  const versioned = f.eventType === 'RELEASE' || f.eventType === 'BREAKING_CHANGE'

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!f.projectId) return setErr('Choose the upstream project where the incident happens.')
    setErr(null)
    run.mutate({
      projectId: f.projectId,
      eventType: f.eventType,
      severity: f.severity,
      version: versioned ? f.version.trim() || undefined : undefined,
      previousVersion: versioned ? f.previousVersion.trim() || undefined : undefined,
      maxDepth: Number(f.maxDepth),
      includeCascade: f.includeCascade,
    })
  }

  return (
    <>
      <PageHeader
        title="What-if simulator"
        description="Model an upstream incident and see who is affected, which commitments would trigger and where funding falls short. The server runs it in a read-only transaction: nothing is saved."
      />
      <div className="grid gap-6 xl:grid-cols-[340px_1fr]">
        <Card className="xl:self-start">
          <CardHeader title="Scenario" />
          <CardBody>
            <form onSubmit={submit} className="space-y-4" noValidate>
              <Field label="Upstream project" required>
                {(p) => (
                  <Select {...p} value={f.projectId} onChange={(e) => set('projectId', e.target.value)}>
                    <option value="">Select…</option>
                    {(projects.data?.items ?? []).map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Incident">
                {(p) => (
                  <Select {...p} value={f.eventType} onChange={(e) => set('eventType', e.target.value as EventType)}>
                    {INCIDENTS.map((i) => (
                      <option key={i.value} value={i.value}>
                        {i.label}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Severity">
                {(p) => (
                  <Select {...p} value={f.severity} onChange={(e) => set('severity', e.target.value as Severity)}>
                    {SEVERITIES.map((s) => (
                      <option key={s} value={s}>
                        {humanize(s)}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              {versioned ? (
                <div className="grid grid-cols-2 gap-3">
                  <Field label="From version">{(p) => <Input {...p} value={f.previousVersion} onChange={(e) => set('previousVersion', e.target.value)} placeholder="1.9.0" />}</Field>
                  <Field label="To version">{(p) => <Input {...p} value={f.version} onChange={(e) => set('version', e.target.value)} placeholder="2.0.0" />}</Field>
                </div>
              ) : null}
              <Field label="Depth" hint="How many dependency hops downstream to follow (1–10).">
                {(p) => (
                  <Select {...p} value={f.maxDepth} onChange={(e) => set('maxDepth', e.target.value)}>
                    {Array.from({ length: 10 }, (_, i) => String(i + 1)).map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Checkbox
                label="Include chain reaction"
                description="Also evaluate commitments that trigger when a downstream migration completes."
                checked={f.includeCascade}
                onChange={(c) => set('includeCascade', c)}
              />
              {err ? <Alert tone="danger">{err}</Alert> : null}
              <MutationError error={run.error} />
              <Button type="submit" className="w-full" icon="flask" loading={run.isPending}>
                Run simulation
              </Button>
            </form>
          </CardBody>
        </Card>
        <div>
          {run.data ? (
            <Results r={run.data} />
          ) : (
            <Card>
              <EmptyState icon="flask" title="No simulation yet" description="Choose an upstream project and an incident, then run the simulation." />
            </Card>
          )}
        </div>
      </div>
    </>
  )
}

function Results({ r }: { r: SimulationResult }) {
  const s = r.summary
  const projectsById = new Map(r.affectedProjects.map((p) => [p.projectId, p]))
  const stages = [...new Set(r.commitments.map((c) => c.stage))].sort((a, b) => a - b)

  const affectedColumns: Column<SimulationResult['affectedProjects'][number]>[] = [
    { key: 'name', header: 'Project', cell: (p) => <Link to={`/projects/${p.projectId}`} className="font-medium text-ink hover:text-primary-700">{p.name ?? p.projectId}</Link> },
    { key: 'depth', header: 'Distance', cell: (p) => (p.depth === 1 ? 'Direct dependent' : `${p.depth} hops`) },
    { key: 'covered', header: 'Coverage', cell: (p) => <Badge tone={p.covered ? 'success' : 'warning'} dot>{p.covered ? `${p.eligibleCommitmentIds.length} commitment(s)` : 'Not covered'}</Badge> },
    {
      key: 'gap',
      header: 'Funding gap',
      align: 'right',
      cell: (p) => {
        const entries = Object.entries(p.fundingGapByToken)
        return entries.length === 0 ? <span className="text-ink-subtle">—</span> : entries.map(([t, v]) => <span key={t} className="block">{formatAmount(v, t)}</span>)
      },
    },
  ]

  return (
    <div className="space-y-6">
      <Alert tone="info" title="Simulated result — nothing was saved">
        {humanize(r.scenario.eventType)} ({humanize(r.scenario.severity).toLowerCase()}) in <strong>{r.scenario.project.name}</strong>, followed up to {r.scenario.maxDepth} hop(s)
        {r.scenario.includeCascade ? ' including chain reactions' : ''}. No event, commitment or notification was created.
      </Alert>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[
          ['Affected projects', s.affectedProjectCount],
          ['Covered by commitments', s.coveredProjectCount],
          ['Would trigger', s.eligibleCommitmentCount],
          ['Commitments evaluated', s.evaluatedCommitmentCount],
        ].map(([label, value]) => (
          <div key={label} className="rounded-card border border-line bg-surface p-4 shadow-card">
            <p className="text-xs font-medium text-ink-muted">{label}</p>
            <p className="mt-1.5 text-2xl font-semibold text-ink">{formatCount(Number(value))}</p>
          </div>
        ))}
      </div>

      <Card>
        <CardHeader title="Funding for triggered commitments" description="Confirmed escrow against the amounts that would come due" />
        {s.fundingByToken.length === 0 ? (
          <p className="px-5 py-6 text-[13px] text-ink-muted">No commitment would trigger, so no funding would come due.</p>
        ) : (
          <Table
            caption="Funding by token"
            rows={s.fundingByToken}
            rowKey={(t) => t.tokenSymbol}
            columns={[
              { key: 'token', header: 'Token', cell: (t) => <span className="font-medium text-ink">{t.tokenSymbol}</span> },
              { key: 'req', header: 'Required', align: 'right', cell: (t) => formatAmount(t.required) },
              { key: 'funded', header: 'Confirmed', align: 'right', cell: (t) => formatAmount(t.funded) },
              { key: 'gap', header: 'Gap', align: 'right', cell: (t) => <span className={Number(t.fundingGap) > 0 ? 'font-semibold text-danger-700' : ''}>{formatAmount(t.fundingGap)}</span> },
            ]}
          />
        )}
      </Card>

      <Card>
        <CardHeader title="Affected projects" description="Every project downstream of the incident within the chosen depth" />
        {r.affectedProjects.length === 0 ? (
          <EmptyState icon="graph" title="No downstream projects" description={`Nothing depends on ${r.scenario.project.name}.`} />
        ) : (
          <Table caption="Affected projects" rows={r.affectedProjects} rowKey={(p) => p.projectId} columns={affectedColumns} />
        )}
      </Card>

      <Card>
        <CardHeader title="Potential chain reaction" description="Commitments by stage: stage 1 reacts to the incident; later stages react to completed migrations" />
        {r.commitments.length === 0 ? (
          <EmptyState icon="commitments" title="No commitments would be evaluated" description="No draft or active commitment is attached to the affected projects." />
        ) : (
          <div className="space-y-5 px-5 py-4">
            {stages.map((stage) => (
              <section key={stage}>
                <h3 className="mb-2 flex items-center gap-2 text-[13px] font-semibold text-ink">
                  <span className="rounded bg-navy px-1.5 py-0.5 font-mono text-[11px] text-white">Stage {stage}</span>
                  {stage === 1 ? 'Direct reaction to the incident' : 'After upstream migrations complete'}
                </h3>
                <ul className="space-y-3">
                  {r.commitments
                    .filter((c) => c.stage === stage)
                    .map((c) => (
                      <li key={c.commitmentId} className="rounded-lg border border-line p-3.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <Link to={`/commitments/${c.commitmentId}`} className="text-[13px] font-medium text-primary-700 underline underline-offset-2 hover:decoration-2">
                            {c.title}
                          </Link>
                          <span className="flex gap-1.5">
                            <CommitmentStatusBadge value={c.status} />
                            <Badge tone={c.eligible ? 'success' : 'neutral'} dot>
                              {c.eligible ? 'Would trigger' : 'Would not trigger'}
                            </Badge>
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-ink-muted">
                          Funds {projectsById.get(c.downstreamProjectId)?.name ?? 'downstream project'} · {formatAmount(c.amount, c.tokenSymbol)} · gap {formatAmount(c.fundingGap, c.tokenSymbol)}
                        </p>
                        <ChecksList checks={c.checks} />
                      </li>
                    ))}
                </ul>
              </section>
            ))}
          </div>
        )}
      </Card>
    </div>
  )
}
