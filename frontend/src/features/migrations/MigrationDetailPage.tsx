import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router-dom'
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
  Field,
  Icon,
  LoadingRows,
  Mono,
  PageHeader,
  ReviewStatusBadge,
  Textarea,
} from '../../components/ui'
import { commitmentsApi } from '../../lib/api/commitments'
import { migrationsApi } from '../../lib/api/migrations'
import { queryKeys } from '../../lib/api/queryKeys'
import type { ApprovalDecision, MigrationDetail } from '../../lib/api/types'
import { useAuth } from '../../lib/auth/context'
import { displayUser, formatDateTime, humanize, shortHash } from '../../lib/format'
import { useDocumentTitle } from '../../lib/hooks'

const DECISION_TONE = { APPROVE: 'success', REQUEST_CHANGES: 'warning', REJECT: 'danger' } as const
const DECISION_LABEL = { APPROVE: 'Approved', REQUEST_CHANGES: 'Requested changes', REJECT: 'Rejected' } as const

export function MigrationDetailPage() {
  const { id = '' } = useParams()
  const migration = useQuery({ queryKey: queryKeys.migrations.detail(id), queryFn: () => migrationsApi.get(id) })
  useDocumentTitle(migration.data?.title ?? 'Migration')
  return <QueryView query={migration}>{(m) => <MigrationView m={m} />}</QueryView>
}

function MigrationView({ m }: { m: MigrationDetail }) {
  const qc = useQueryClient()
  const { user } = useAuth()
  const commitment = useQuery({ queryKey: queryKeys.commitments.detail(m.commitmentId), queryFn: () => commitmentsApi.get(m.commitmentId) })
  const c = commitment.data
  const involved =
    user?.role === 'ADMIN' ||
    Boolean(c && user?.maintainerships.some((x) => [c.downstreamProjectId, c.upstreamProjectId, c.sponsorProjectId].includes(x.project.id)))

  const refresh = useMutation({
    mutationFn: () => migrationsApi.refreshMetadata(m.id),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.migrations.detail(m.id) }),
  })
  const meta = m.metadata
  const approvals = m.approvals.filter((a) => a.decision === 'APPROVE').length

  return (
    <>
      <PageHeader
        breadcrumbs={[{ label: 'Migration workspace', to: '/migrations' }, { label: `${m.repositoryFullName}#${m.prNumber}` }]}
        title={m.title ?? meta?.title ?? `${m.repositoryFullName}#${m.prNumber}`}
        actions={
          <>
            <a href={m.prUrl} target="_blank" rel="noreferrer noopener" className="inline-flex h-9.5 items-center gap-2 rounded-lg border border-line-strong bg-surface px-4 text-sm font-medium text-ink shadow-card hover:bg-surface-muted">
              <Icon name="external" size={16} /> Open on GitHub
            </a>
            {involved ? (
              <Button variant="secondary" icon="refresh" loading={refresh.isPending} onClick={() => refresh.mutate()}>
                Refresh metadata
              </Button>
            ) : null}
          </>
        }
      />
      <div className="mb-6 flex flex-wrap gap-2">
        <ReviewStatusBadge value={m.reviewStatus} />
        <Badge tone="outline">
          {approvals} / {m.commitment.requiredApprovals} approvals
        </Badge>
        <CommitmentStatusBadge value={m.commitment.status} />
      </div>
      <MutationError error={refresh.error} />

      <div className="grid gap-6 xl:grid-cols-3">
        <div className="space-y-6 xl:col-span-2">
          <Card>
            <CardHeader title="Pull request evidence" description={m.metadataFetchedAt ? `Fetched from GitHub ${formatDateTime(m.metadataFetchedAt)}` : undefined} />
            <CardBody>
              {m.metadataStatus === 'UNAVAILABLE' ? (
                <Alert tone="warning" title="GitHub metadata unavailable" className="mb-4">
                  {m.metadataError ?? 'GitHub did not return this pull request.'} Reviewers should verify the PR on GitHub directly.
                </Alert>
              ) : null}
              <DescriptionList
                columns={3}
                items={[
                  { label: 'State', value: m.merged ? <Badge tone="success">Merged</Badge> : m.prState ? <Badge tone="outline">{humanize(m.prState)}</Badge> : '—' },
                  { label: 'Merged at', value: formatDateTime(m.mergedAt) },
                  { label: 'Author (GitHub)', value: m.githubAuthor ?? '—' },
                  { label: 'Head commit', value: m.headSha ? <Mono>{shortHash(m.headSha)}</Mono> : '—' },
                  { label: 'Base branch', value: meta?.baseRef ?? '—' },
                  {
                    label: 'Changes',
                    value:
                      meta?.changedFiles !== undefined ? (
                        <span>
                          {meta.changedFiles} files · <span className="text-success-600">+{meta.additions}</span> <span className="text-danger-700">−{meta.deletions}</span>
                        </span>
                      ) : (
                        '—'
                      ),
                  },
                  {
                    label: 'GitHub reviews',
                    value: meta?.reviews ? `${meta.reviews.approved} approved · ${meta.reviews.changesRequested} changes requested` : '—',
                  },
                  { label: 'Submitted', value: formatDateTime(m.createdAt) },
                  { label: 'Repository', value: m.repositoryFullName },
                ]}
              />
              {m.notes ? (
                <div className="mt-5 rounded-lg bg-surface-muted px-4 py-3 text-[13px]">
                  <p className="mb-1 text-xs font-semibold text-ink-muted">Notes from the submitter</p>
                  <p className="whitespace-pre-wrap text-ink">{m.notes}</p>
                </div>
              ) : null}
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Review history" />
            {m.approvals.length === 0 ? (
              <EmptyState icon="review" title="No reviews yet" />
            ) : (
              <ul className="divide-y divide-line">
                {m.approvals.map((a) => (
                  <li key={a.id} className="px-5 py-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[13px] font-medium text-ink">{a.approver ? displayUser(a.approver) : a.approverId.slice(0, 8)}</span>
                      <span className="flex items-center gap-2">
                        <Badge tone={DECISION_TONE[a.decision]} dot>
                          {DECISION_LABEL[a.decision]}
                        </Badge>
                        <span className="text-xs text-ink-muted">{formatDateTime(a.createdAt)}</span>
                      </span>
                    </div>
                    {a.comment ? <p className="mt-1.5 text-[13px] whitespace-pre-wrap text-ink-body">{a.comment}</p> : null}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="space-y-6">
          <ReviewPanel m={m} />
          <Card>
            <CardHeader title="Commitment" />
            <CardBody>
              {commitment.isPending ? (
                <LoadingRows rows={2} />
              ) : c ? (
                <DescriptionList
                  columns={1}
                  items={[
                    { label: 'Title', value: <Link className="text-primary-700 hover:underline" to={`/commitments/${c.id}`}>{c.title}</Link> },
                    { label: 'Downstream (contributor)', value: c.downstreamProject.name },
                    { label: 'Reviewers from', value: `${c.upstreamProject.name} or ${c.sponsorProject.name}` },
                    { label: 'Deadline', value: formatDateTime(c.deadlineAt) },
                  ]}
                />
              ) : (
                <p className="text-[13px] text-ink-muted">Commitment could not be loaded.</p>
              )}
            </CardBody>
          </Card>
        </div>
      </div>
    </>
  )
}

/** Review actions appear only when the server says this user may review now. */
function ReviewPanel({ m }: { m: MigrationDetail }) {
  const qc = useQueryClient()
  const eligibility = useQuery({ queryKey: queryKeys.migrations.eligibility(m.id), queryFn: () => migrationsApi.eligibility(m.id) })
  const [comment, setComment] = useState('')
  const [decision, setDecision] = useState<ApprovalDecision | null>(null)
  const [err, setErr] = useState<string | null>(null)

  const review = useMutation({
    mutationFn: (d: ApprovalDecision) => migrationsApi.review(m.id, { decision: d, comment: comment.trim() || undefined }),
    onSuccess: async () => {
      setComment('')
      setDecision(null)
      await Promise.all([
        qc.invalidateQueries({ queryKey: queryKeys.migrations.all }),
        qc.invalidateQueries({ queryKey: queryKeys.commitments.all }),
        qc.invalidateQueries({ queryKey: queryKeys.executions.all }),
        qc.invalidateQueries({ queryKey: queryKeys.overview }),
      ])
    },
  })

  const submit = (d: ApprovalDecision) => (e?: FormEvent) => {
    e?.preventDefault()
    if (d !== 'APPROVE' && !comment.trim()) return setErr('A comment is required when requesting changes or rejecting.')
    setErr(null)
    setDecision(d)
    review.mutate(d)
  }

  return (
    <Card>
      <CardHeader title="Your review" />
      <CardBody>
        <QueryView query={eligibility} loading={<LoadingRows rows={1} />}>
          {(e) =>
            !e.canReview ? (
              <div className="flex gap-2.5 text-[13px] text-ink-muted">
                <Icon name="lock" size={16} className="mt-0.5 shrink-0" />
                <p>{e.reason ?? 'You cannot review this migration.'}</p>
              </div>
            ) : (
              <form className="space-y-3" onSubmit={submit('APPROVE')} noValidate>
                <Field label="Comment" hint="Required to request changes or reject.">
                  {(p) => <Textarea {...p} value={comment} onChange={(ev) => setComment(ev.target.value)} maxLength={2000} />}
                </Field>
                {err ? <Alert tone="danger">{err}</Alert> : null}
                <MutationError error={review.error} />
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" icon="check" loading={review.isPending && decision === 'APPROVE'} disabled={review.isPending}>
                    Approve
                  </Button>
                  <Button variant="secondary" loading={review.isPending && decision === 'REQUEST_CHANGES'} disabled={review.isPending} onClick={() => submit('REQUEST_CHANGES')()}>
                    Request changes
                  </Button>
                  <Button variant="danger" loading={review.isPending && decision === 'REJECT'} disabled={review.isPending} onClick={() => submit('REJECT')()}>
                    Reject
                  </Button>
                </div>
              </form>
            )
          }
        </QueryView>
      </CardBody>
    </Card>
  )
}
