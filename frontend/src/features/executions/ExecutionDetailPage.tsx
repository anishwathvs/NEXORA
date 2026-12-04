import { useQuery } from '@tanstack/react-query'
import { Link, useParams } from 'react-router-dom'
import { TxHash } from '../../components/chain/TxStatus'
import { QueryView } from '../../components/QueryView'
import {
  Alert,
  Badge,
  Card,
  CardBody,
  CardHeader,
  CommitmentStatusBadge,
  DescriptionList,
  EmptyState,
  EscrowStatusBadge,
  EventStatusBadge,
  ExecutionStatusBadge,
  FundingStatusBadge,
  LoadingRows,
  Mono,
  PageHeader,
  ReviewStatusBadge,
} from '../../components/ui'
import { escrowApi, executionsApi } from '../../lib/api/misc'
import { queryKeys } from '../../lib/api/queryKeys'
import type { ExecutionDetail } from '../../lib/api/types'
import { displayUser, formatAmount, formatDateTime, humanize, shortAddress } from '../../lib/format'
import { useDocumentTitle } from '../../lib/hooks'
import { ReleaseCard } from './ReleaseCard'

export function ExecutionDetailPage() {
  const { id = '' } = useParams()
  const execution = useQuery({ queryKey: queryKeys.executions.detail(id), queryFn: () => executionsApi.get(id) })
  useDocumentTitle('Execution')
  return <QueryView query={execution}>{(x) => <ExecutionView x={x} />}</QueryView>
}

function ExecutionView({ x }: { x: ExecutionDetail }) {
  const c = x.commitment
  const escrowQ = { commitmentId: c.id, take: 50 }
  const escrow = useQuery({ queryKey: queryKeys.escrow.list(escrowQ), queryFn: () => escrowApi.list(escrowQ) })

  return (
    <>
      <PageHeader
        breadcrumbs={[{ label: 'Execution explorer', to: '/executions' }, { label: `Execution ${x.id.slice(0, 8)}` }]}
        title={`Settlement of ${formatAmount(x.amount, x.tokenSymbol)}`}
        description={c.title}
      />
      <div className="mb-6 flex flex-wrap gap-2">
        <ExecutionStatusBadge value={x.status} />
        <CommitmentStatusBadge value={c.status} />
        <FundingStatusBadge value={c.fundingStatus} />
      </div>
      {x.status === 'PENDING' ? (
        <Alert tone="info" className="mb-6" title="Approved off-chain, not settled">
          The migration was approved and this settlement is waiting for an on-chain transaction. No transaction has been submitted, so no funds have moved.
        </Alert>
      ) : x.status === 'SUBMITTED' ? (
        <Alert tone="warning" className="mb-6" title="Submitted, not yet confirmed">
          A transaction was submitted but is not confirmed yet. NEXORA confirms it once its FundsReleased event is in a final block.
        </Alert>
      ) : null}

      <div className="grid gap-6 xl:grid-cols-3">
        <div className="space-y-6 xl:col-span-2">
          <Card>
            <CardHeader title="Settlement" />
            <CardBody>
              <DescriptionList
                columns={2}
                items={[
                  ...(c.milestones.length > 1
                    ? [{ label: 'Milestone', value: `${x.milestoneIndex + 1} of ${c.milestones.length}: ${c.milestones.find((m) => m.index === x.milestoneIndex)?.title ?? '—'}` }]
                    : []),
                  { label: 'Amount', value: formatAmount(x.amount, x.tokenSymbol) },
                  { label: 'Recipient', value: x.recipientAddress ? <Mono>{x.recipientAddress}</Mono> : 'Not set' },
                  { label: 'Chain id', value: x.chainId },
                  { label: 'Transaction', value: x.txHash ? <TxHash hash={x.txHash} /> : 'Not submitted' },
                  { label: 'Block', value: x.blockNumber ?? '—' },
                  { label: 'Created', value: formatDateTime(x.createdAt) },
                  { label: 'Submitted', value: formatDateTime(x.submittedAt) },
                  { label: 'Confirmed', value: formatDateTime(x.confirmedAt) },
                  ...(x.failureReason ? [{ label: 'Failure reason', value: x.failureReason }] : []),
                ]}
              />
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Approvals" description={`${c.milestones.find((m) => m.index === x.milestoneIndex)?.requiredApprovals ?? c.requiredApprovals} required`} />
            {!x.migrationPr ? (
              <EmptyState icon="review" title="No migration linked" />
            ) : (
              <>
                <Link to={`/migrations/${x.migrationPr.id}`} className="flex items-center justify-between gap-3 border-b border-line px-5 py-3 hover:bg-surface-muted/70">
                  <span className="text-[13px] font-medium text-ink">
                    {x.migrationPr.repositoryFullName}#{x.migrationPr.prNumber}
                  </span>
                  <ReviewStatusBadge value={x.migrationPr.reviewStatus} />
                </Link>
                <ul className="divide-y divide-line">
                  {x.migrationPr.approvals.map((a) => (
                    <li key={a.id} className="flex items-center justify-between px-5 py-2.5 text-[13px]">
                      <span className="text-ink">{a.approver ? displayUser(a.approver) : `Reviewer ${a.approverId.slice(0, 8)}`}</span>
                      <span className="flex items-center gap-2">
                        <Badge tone={a.decision === 'APPROVE' ? 'success' : a.decision === 'REJECT' ? 'danger' : 'warning'}>{humanize(a.decision)}</Badge>
                        <span className="text-xs text-ink-muted">{formatDateTime(a.createdAt)}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Card>

          <Card>
            <CardHeader title="Downstream activations" description="Chain-reaction events emitted after this settlement was confirmed" />
            {x.reactionEvents.length === 0 ? (
              <EmptyState
                icon="graph"
                title="No chain reaction"
                description={x.status === 'CONFIRMED' ? 'No downstream commitment reacted to this migration.' : 'A chain reaction can only start after the settlement is confirmed on-chain.'}
              />
            ) : (
              <ul className="divide-y divide-line">
                {x.reactionEvents.map((e) => (
                  <li key={e.id}>
                    <Link to={`/events/${e.id}`} className="flex items-center justify-between gap-3 px-5 py-3 hover:bg-surface-muted/70">
                      <span className="text-[13px] text-ink">
                        {humanize(e.type)} · {e.impactSummary ? `${e.impactSummary.triggeredCommitmentIds.length} commitment(s) triggered` : 'not processed'}
                      </span>
                      <EventStatusBadge value={e.status} />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="space-y-6">
          {x.status === 'PENDING' && c.onchainId ? <ReleaseCard x={x} /> : null}
          <Card>
            <CardHeader title="Relationships" />
            <CardBody>
              <DescriptionList
                columns={1}
                items={[
                  { label: 'Commitment', value: <Link className="text-primary-700 underline underline-offset-2 hover:decoration-2" to={`/commitments/${c.id}`}>{c.title}</Link> },
                  {
                    label: 'Triggering event',
                    value: c.triggeredByEventId ? (
                      <Link className="text-primary-700 underline underline-offset-2 hover:decoration-2" to={`/events/${c.triggeredByEventId}`}>
                        View event
                      </Link>
                    ) : (
                      '—'
                    ),
                  },
                  { label: 'Recipient', value: shortAddress(x.recipientAddress) },
                ]}
              />
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Escrow records" description="Only confirmed records count as funding" />
            <QueryView query={escrow} loading={<LoadingRows rows={2} />}>
              {(page) =>
                page.items.length === 0 ? (
                  <p className="px-5 py-6 text-center text-[13px] text-ink-muted">No escrow records.</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {page.items.map((r) => (
                      <li key={r.id} className="px-5 py-3 text-[13px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-ink">
                            {humanize(r.type)} {formatAmount(r.amount, r.tokenSymbol)}
                          </span>
                          <EscrowStatusBadge value={r.status} />
                        </div>
                        <p className="mt-1 text-xs text-ink-muted">{r.txHash ? <TxHash hash={r.txHash} /> : 'No transaction'}</p>
                      </li>
                    ))}
                  </ul>
                )
              }
            </QueryView>
          </Card>
        </div>
      </div>
    </>
  )
}
