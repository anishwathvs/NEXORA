import { submissionTerms } from '../commitments/milestonePlan'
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
import { chainApi } from '../../lib/api/chain'
import { commitmentsApi } from '../../lib/api/commitments'
import { migrationsApi } from '../../lib/api/migrations'
import { queryKeys } from '../../lib/api/queryKeys'
import type { ApprovalDecision, CommitmentDetail, MigrationDetail } from '../../lib/api/types'
import { useAuth } from '../../lib/auth/context'
import { useWallet } from '../../lib/chain/context'
import { describeTxError, signReleaseApproval } from '../../lib/chain/signer'
import { displayUser, formatAmount, formatDateTime, humanize, shortHash } from '../../lib/format'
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
          {approvals} / {submissionTerms(m.commitment.milestones, m.milestoneIndex, m.commitment).requiredApprovals} approvals
        </Badge>
        {submissionTerms(m.commitment.milestones, m.milestoneIndex, m.commitment).label ? (
          <Badge tone="navy">
            {submissionTerms(m.commitment.milestones, m.milestoneIndex, m.commitment).label}
          </Badge>
        ) : null}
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
          {c?.onchainId && user && m.approvals.some((a) => a.approverId === user.id && a.decision === 'APPROVE') ? <ReleaseSignatureCard m={m} c={c} /> : null}
          <Card>
            <CardHeader title="Commitment" />
            <CardBody>
              {commitment.isPending ? (
                <LoadingRows rows={2} />
              ) : c ? (
                <DescriptionList
                  columns={1}
                  items={[
                    { label: 'Title', value: <Link className="text-primary-700 underline underline-offset-2 hover:decoration-2" to={`/commitments/${c.id}`}>{c.title}</Link> },
                    { label: 'Downstream (contributor)', value: c.downstreamProject.name },
                    { label: 'Reviewers from', value: `${c.upstreamProject.name} or ${c.sponsorProject.name}` },
                    ...(c.milestones.length > 1
                      ? [
                          {
                            label: `Milestone ${m.milestoneIndex + 1} of ${c.milestones.length}`,
                            value: `${c.milestones.find((ms) => ms.index === m.milestoneIndex)?.title ?? '—'} · ${formatAmount(c.milestones.find((ms) => ms.index === m.milestoneIndex)?.amount ?? '0', c.tokenSymbol)}`,
                          },
                        ]
                      : []),
                    { label: 'Deadline', value: formatDateTime(c.milestones.find((ms) => ms.index === m.milestoneIndex)?.deadlineAt ?? c.deadlineAt) },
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

  const wallet = useWallet()
  const needsSignature = Boolean(eligibility.data?.requiresReleaseSignature)
  const [signing, setSigning] = useState(false)
  const review = useMutation({
    mutationFn: async (d: ApprovalDecision) => {
      let releaseSignature: string | undefined
      if (d === 'APPROVE' && needsSignature) releaseSignature = await signRelease(m.id, wallet, setSigning)
      return migrationsApi.review(m.id, { decision: d, comment: comment.trim() || undefined, releaseSignature })
    },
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
                {e.requiresReleaseSignature ? (
                  <Alert tone="info" title="Approval is signed on-chain">
                    This commitment is registered on-chain. Approving asks your wallet for an EIP-712 release signature; the escrow releases funds only
                    with enough of these signatures. Signing costs no gas.
                    {!wallet.ready ? <span className="mt-1 block font-medium">{wallet.notReadyReason}</span> : null}
                  </Alert>
                ) : null}
                {signing ? <Alert tone="info">Confirm the release signature in your wallet…</Alert> : null}
                {err ? <Alert tone="danger">{err}</Alert> : null}
                <MutationError error={review.error} />
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" icon="check" loading={review.isPending && decision === 'APPROVE'} disabled={review.isPending || (e.requiresReleaseSignature && !wallet.ready)}>
                    {e.requiresReleaseSignature ? 'Sign and approve' : 'Approve'}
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

/** Asks the wallet for the EIP-712 ReleaseApproval the backend prepared. */
async function signRelease(migrationPrId: string, wallet: ReturnType<typeof useWallet>, setSigning: (v: boolean) => void): Promise<string> {
  if (!wallet.ready || !wallet.provider || !wallet.account) throw new Error(wallet.notReadyReason ?? 'Connect your wallet first.')
  const info = await chainApi.releaseApproval(migrationPrId)
  if (!info.isRegisteredApprover)
    throw new Error('Your wallet is not one of the approvers registered on-chain for this commitment, so its signature cannot release funds.')
  setSigning(true)
  try {
    return await signReleaseApproval(wallet.provider, wallet.account, info.typedData)
  } catch (error) {
    throw new Error(await describeTxError(error))
  } finally {
    setSigning(false)
  }
}

/** For an approval given without a release signature (e.g. before on-chain registration). */
function ReleaseSignatureCard({ m, c }: { m: MigrationDetail; c: CommitmentDetail }) {
  const qc = useQueryClient()
  const wallet = useWallet()
  const [signing, setSigning] = useState(false)
  const signable = c.onchainStatus === 'TRIGGERED'
  const info = useQuery({ queryKey: queryKeys.chain.releaseApproval(m.id), queryFn: () => chainApi.releaseApproval(m.id), enabled: signable })
  const add = useMutation({
    mutationFn: async () => chainApi.addReleaseSignature(m.id, await signRelease(m.id, wallet, setSigning)),
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: queryKeys.chain.all }),
        qc.invalidateQueries({ queryKey: queryKeys.migrations.all }),
        qc.invalidateQueries({ queryKey: queryKeys.executions.all }),
      ]),
  })
  if (!signable) return null
  return (
    <Card>
      <CardHeader title="Release signature" description="EIP-712 approval the escrow contract verifies" />
      <CardBody className="space-y-3 text-[13px]">
        <QueryView query={info} loading={<LoadingRows rows={1} />}>
          {(i) =>
            i.signedAt ? (
              <p className="flex items-center gap-2 text-ink">
                <Icon name="check" size={16} className="text-success-600" /> Signed {formatDateTime(i.signedAt)}
              </p>
            ) : !i.isRegisteredApprover ? (
              <p className="text-ink-muted">Your wallet is not a registered on-chain approver for this commitment.</p>
            ) : (
              <>
                <p className="text-ink-muted">You approved this migration, but no release signature is recorded for your wallet yet.</p>
                {!wallet.ready ? <Alert tone="warning">{wallet.notReadyReason}</Alert> : null}
                {signing ? <Alert tone="info">Confirm the release signature in your wallet…</Alert> : null}
                <MutationError error={add.error} />
                <Button icon="shield" loading={add.isPending} disabled={!wallet.ready} onClick={() => add.mutate()}>
                  Sign release approval
                </Button>
              </>
            )
          }
        </QueryView>
      </CardBody>
    </Card>
  )
}
