import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useParams } from 'react-router-dom'
import { ChecksList } from '../../components/ChecksList'
import { MutationError } from '../../components/MutationError'
import { QueryView } from '../../components/QueryView'
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  CommitmentStatusBadge,
  DescriptionList,
  EmptyState,
  EventSourceBadge,
  EventStatusBadge,
  Icon,
  PageHeader,
  SeverityBadge,
} from '../../components/ui'
import { chainApi } from '../../lib/api/chain'
import { eventsApi } from '../../lib/api/events'
import { queryKeys } from '../../lib/api/queryKeys'
import type { EventDetail, ImpactedProject } from '../../lib/api/types'
import { useCanManage } from '../../lib/auth/context'
import { formatDateTime, humanize } from '../../lib/format'
import { useDocumentTitle } from '../../lib/hooks'

export function EventDetailPage() {
  const { id = '' } = useParams()
  const event = useQuery({ queryKey: queryKeys.events.detail(id), queryFn: () => eventsApi.get(id) })
  useDocumentTitle(event.data?.title ?? 'Event')
  return <QueryView query={event}>{(e) => <EventView e={e} />}</QueryView>
}

function EventView({ e }: { e: EventDetail }) {
  const qc = useQueryClient()
  const canManage = useCanManage(e.projectId)
  const canProcess = canManage && (e.status === 'RECEIVED' || e.status === 'FAILED')
  const process = useMutation({
    mutationFn: () => eventsApi.process(e.id),
    onSettled: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: queryKeys.events.all }),
        qc.invalidateQueries({ queryKey: queryKeys.commitments.all }),
        qc.invalidateQueries({ queryKey: queryKeys.overview }),
        qc.invalidateQueries({ queryKey: queryKeys.risk.all }),
        qc.invalidateQueries({ queryKey: queryKeys.notifications.all }),
      ]),
  })
  const impact = e.impactSummary

  return (
    <>
      <PageHeader
        breadcrumbs={[{ label: 'Event monitor', to: '/events' }, { label: e.title }]}
        title={e.title}
        actions={
          canProcess ? (
            <Button icon="refresh" loading={process.isPending} onClick={() => process.mutate()}>
              {e.status === 'FAILED' ? 'Retry processing' : 'Process event'}
            </Button>
          ) : null
        }
      />
      <div className="mb-6 flex flex-wrap gap-2">
        <Badge tone="outline">{humanize(e.type)}</Badge>
        <SeverityBadge value={e.severity} />
        <EventSourceBadge value={e.source} />
        <EventStatusBadge value={e.status} />
        <Badge
          tone={e.verificationStatus === 'VERIFIED' ? 'success' : e.verificationStatus === 'FAILED' ? 'danger' : 'outline'}
          title={e.verificationDetail ?? 'Facts checked against the source before any on-chain trigger'}
        >
          <Icon name="shield" size={12} /> {e.verificationStatus === 'VERIFIED' ? 'Source verified' : e.verificationStatus === 'FAILED' ? 'Verification failed' : 'Not verified'}
        </Badge>
      </div>
      <VerificationPanel e={e} canVerify={canManage} />
      {e.source === 'MANUAL' ? (
        <Alert tone="warning" className="mb-6" title="Manually registered">
          This event was declared by a maintainer through NEXORA, not received from GitHub.
        </Alert>
      ) : e.source === 'SIMULATED' ? (
        <Alert tone="warning" className="mb-6" title="Simulated demonstration event">
          This event did not happen. It was created to demonstrate NEXORA; it is never verified and never settles on-chain automatically.
        </Alert>
      ) : e.source === 'GITHUB' && !e.registeredById ? (
        <Alert tone="info" className="mb-6" title="Received from a signed GitHub webhook">
          GitHub delivered this event to NEXORA with a valid signature for {e.project.githubFullName}. It is marked verified only once the GitHub API also confirms it.
        </Alert>
      ) : null}
      <MutationError error={process.error} />
      {e.processingError ? (
        <Alert tone="danger" title="Processing failed" className="mb-6">
          {e.processingError}
        </Alert>
      ) : null}

      <div className="grid gap-6 xl:grid-cols-3">
        <div className="space-y-6 xl:col-span-2">
          <Card>
            <CardHeader title="Impact" description={e.status === 'PROCESSED' ? `Processed ${formatDateTime(e.processedAt)}` : 'Available after processing'} />
            {!impact ? (
              <EmptyState icon="events" title="Not processed yet" description="Processing finds the affected downstream projects and evaluates every active commitment on this project." />
            ) : (
              <CardBody className="space-y-6">
                <div>
                  <h3 className="mb-2 text-[13px] font-semibold text-ink">Affected projects ({impact.affectedProjects.length})</h3>
                  {impact.affectedProjects.length === 0 ? (
                    <p className="text-[13px] text-ink-muted">
                      {impact.unaffectedProjects?.length ? 'No dependent is affected by this event.' : `No project depends on ${e.project.name}.`}
                    </p>
                  ) : (
                    <ImpactList projects={impact.affectedProjects} />
                  )}
                </div>
                {impact.unaffectedProjects?.length ? (
                  <div>
                    <h3 className="mb-2 text-[13px] font-semibold text-ink">Not affected ({impact.unaffectedProjects.length})</h3>
                    <ImpactList projects={impact.unaffectedProjects} />
                  </div>
                ) : null}
                <div>
                  <h3 className="mb-2 text-[13px] font-semibold text-ink">Evaluated commitments ({impact.evaluatedCommitments.length})</h3>
                  {impact.evaluatedCommitments.length === 0 ? (
                    <p className="text-[13px] text-ink-muted">No active commitment was attached to this project.</p>
                  ) : (
                    <ul className="space-y-3">
                      {impact.evaluatedCommitments.map((c) => (
                        <li key={c.commitmentId} className="rounded-lg border border-line p-3.5">
                          <div className="flex items-center justify-between gap-3">
                            <Link to={`/commitments/${c.commitmentId}`} className="text-[13px] font-medium text-primary-700 underline underline-offset-2 hover:decoration-2">
                              Commitment {c.commitmentId.slice(0, 8)}
                            </Link>
                            <Badge tone={c.eligible ? 'success' : 'neutral'} dot>
                              {impact.triggeredCommitmentIds.includes(c.commitmentId) ? 'Triggered' : c.eligible ? 'Eligible' : 'Not eligible'}
                            </Badge>
                          </div>
                          <ChecksList checks={c.checks} />
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </CardBody>
            )}
          </Card>
          {e.triggeredCommitments.length > 0 ? (
            <Card>
              <CardHeader title="Triggered commitments" />
              <ul className="divide-y divide-line">
                {e.triggeredCommitments.map((c) => (
                  <li key={c.id}>
                    <Link to={`/commitments/${c.id}`} className="flex items-center justify-between gap-3 px-5 py-3 hover:bg-surface-muted/70">
                      <span className="text-[13px] font-medium text-ink">{c.title}</span>
                      <CommitmentStatusBadge value={c.status} />
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
        </div>
        <Card>
          <CardHeader title="Details" />
          <CardBody>
            <DescriptionList
              columns={1}
              items={[
                { label: 'Project', value: <Link className="text-primary-700 underline underline-offset-2 hover:decoration-2" to={`/projects/${e.projectId}`}>{e.project.name}</Link> },
                { label: 'Version', value: e.version ? `${e.previousVersion ? `${e.previousVersion} → ` : ''}${e.version}` : '—' },
                { label: 'Occurred', value: formatDateTime(e.occurredAt) },
                { label: 'Registered', value: formatDateTime(e.createdAt) },
                { label: 'Processed', value: formatDateTime(e.processedAt) },
                { label: 'External id', value: e.externalId ?? '—' },
                {
                  label: 'Source',
                  value: e.sourceUrl ? (
                    <a href={e.sourceUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 break-all text-primary-700 underline underline-offset-2 hover:decoration-2">
                      {e.sourceUrl} <Icon name="external" size={12} />
                    </a>
                  ) : (
                    '—'
                  ),
                },
                ...(e.description ? [{ label: 'Description', value: <span className="whitespace-pre-wrap">{e.description}</span> }] : []),
              ]}
            />
          </CardBody>
        </Card>
      </div>
    </>
  )
}

/**
 * On-chain triggers require the event's facts to be verified against GitHub
 * (release, advisory or repository state). Manual events are never verified.
 */
function VerificationPanel({ e, canVerify }: { e: EventDetail; canVerify: boolean }) {
  const qc = useQueryClient()
  const verify = useMutation({
    mutationFn: () => chainApi.verifyEvent(e.id),
    onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.events.all }),
  })
  if (e.source === 'MANUAL' || e.verificationStatus === 'VERIFIED') return null
  return (
    <div className="mb-6 space-y-2">
      <Alert tone={e.verificationStatus === 'FAILED' ? 'danger' : 'info'} title={e.verificationStatus === 'FAILED' ? 'Source verification failed' : 'Not verified against the source yet'}>
        {e.verificationDetail ?? 'NEXORA triggers registered on-chain commitments only for events whose facts it verified against GitHub.'}
        {canVerify ? (
          <span className="mt-2 block">
            <Button size="sm" variant="secondary" icon="shield" loading={verify.isPending} onClick={() => verify.mutate()}>
              Verify now
            </Button>
          </span>
        ) : null}
      </Alert>
      <MutationError error={verify.error} />
    </div>
  )
}

/** Dependents with the version-aware reason they are (or are not) affected. */
function ImpactList({ projects }: { projects: ImpactedProject[] }) {
  return (
    <ul className="divide-y divide-line rounded-lg border border-line">
      {[...projects]
        .sort((a, b) => a.depth - b.depth || a.name.localeCompare(b.name))
        .map((p) => (
          <li key={p.projectId} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 px-3.5 py-2.5 text-[13px]">
            <div className="min-w-0">
              <Link to={`/projects/${p.projectId}`} className="font-medium text-primary-700 underline underline-offset-2 hover:decoration-2">
                {p.name}
              </Link>
              {p.reason ? <p className="mt-0.5 text-xs text-ink-muted">{p.reason}</p> : null}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {p.versionRange ? <Badge tone="outline">range {p.versionRange}</Badge> : null}
              <Badge tone={p.depth === 1 ? 'blue' : 'outline'}>{p.depth === 1 ? 'direct' : `depth ${p.depth}`}</Badge>
              {p.verdict ? (
                <Badge tone={p.verdict === 'AFFECTED' ? 'danger' : p.verdict === 'UNKNOWN' ? 'warning' : 'success'}>
                  {p.verdict === 'AFFECTED' ? 'Affected' : p.verdict === 'UNKNOWN' ? 'Assumed affected' : 'Not affected'}
                </Badge>
              ) : null}
            </div>
          </li>
        ))}
    </ul>
  )
}
