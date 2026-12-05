import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent, type ReactNode } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { Meter } from '../../components/charts/Meter'
import { MutationError } from '../../components/MutationError'
import { TxHash } from '../../components/chain/TxStatus'
import { QueryView } from '../../components/QueryView'
import {
  Alert,
  Badge,
  Button,
  ButtonLink,
  Card,
  CardBody,
  CardHeader,
  CommitmentStatusBadge,
  DescriptionList,
  Dialog,
  EmptyState,
  EscrowStatusBadge,
  ExecutionStatusBadge,
  Field,
  FundingStatusBadge,
  Icon,
  Input,
  LoadingRows,
  Mono,
  PageHeader,
  ReviewStatusBadge,
  SeverityBadge,
} from '../../components/ui'
import { commitmentsApi } from '../../lib/api/commitments'
import { escrowApi } from '../../lib/api/misc'
import { queryKeys } from '../../lib/api/queryKeys'
import type { CommitmentDetail } from '../../lib/api/types'
import { useAuth, useCanManage } from '../../lib/auth/context'
import { cn } from '../../lib/cn'
import { displayUser, formatAmount, formatDate, formatDateTime, humanize, shortAddress, shortHash } from '../../lib/format'
import { useDocumentTitle, useNow } from '../../lib/hooks'
import { SubmitMigrationDialog } from '../migrations/SubmitMigrationDialog'
import { OnchainEscrowCard } from './OnchainEscrowCard'
import { LIFECYCLE, presetFor } from './triggers'

export function CommitmentDetailPage() {
  const { id = '' } = useParams()
  const detail = useQuery({ queryKey: queryKeys.commitments.detail(id), queryFn: () => commitmentsApi.get(id) })
  useDocumentTitle(detail.data?.title ?? 'Commitment')
  return <QueryView query={detail}>{(c) => <CommitmentView c={c} />}</QueryView>
}

function CommitmentView({ c }: { c: CommitmentDetail }) {
  const qc = useQueryClient()
  const { user } = useAuth()
  const canSponsor = useCanManage(c.sponsorProjectId)
  const isDownstream = Boolean(user?.maintainerships.some((m) => m.project.id === c.downstreamProjectId))
  const [confirm, setConfirm] = useState<'activate' | 'cancel' | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: queryKeys.commitments.all }),
      qc.invalidateQueries({ queryKey: queryKeys.overview }),
      qc.invalidateQueries({ queryKey: queryKeys.risk.all }),
    ])
  const transition = useMutation({
    mutationFn: (action: 'activate' | 'cancel') => (action === 'activate' ? commitmentsApi.activate(c.id) : commitmentsApi.cancel(c.id)),
    onSuccess: async () => {
      await refresh()
      setConfirm(null)
    },
  })

  const preset = presetFor(c.triggerEventType, c.minSeverity)
  const now = useNow()
  const deadlinePassed = c.deadlineAt ? new Date(c.deadlineAt).getTime() < now : false

  return (
    <>
      <PageHeader
        breadcrumbs={[{ label: 'Commitment studio', to: '/commitments' }, { label: c.title }]}
        title={c.title}
        description={c.description ?? undefined}
        actions={
          <>
            {c.triggeredByEventId || c.onchainParentId !== null ? (
              <ButtonLink to={`/commitments/${c.id}/journey`} icon="graph" variant="secondary">
                Chain of consequences
              </ButtonLink>
            ) : null}
            {canSponsor && c.status === 'DRAFT' ? (
              <>
                <ButtonLink to={`/commitments/${c.id}/edit`} icon="edit">
                  Edit
                </ButtonLink>
                <Button icon="check" onClick={() => setConfirm('activate')}>
                  Activate
                </Button>
              </>
            ) : null}
            {canSponsor && c.onchainId === null && (c.status === 'DRAFT' || c.status === 'ACTIVE') ? (
              <Button variant="danger" onClick={() => setConfirm('cancel')}>
                Cancel commitment
              </Button>
            ) : null}
            {isDownstream && c.status === 'TRIGGERED' && !deadlinePassed ? (
              <Button icon="migrations" onClick={() => setSubmitting(true)}>
                Submit migration PR
              </Button>
            ) : null}
          </>
        }
      />

      <div className="mb-6 flex flex-wrap items-center gap-2">
        <CommitmentStatusBadge value={c.status} />
        <FundingStatusBadge value={c.fundingStatus} />
        {c.deadlineAt ? (
          <Badge tone={deadlinePassed ? 'danger' : 'outline'}>
            <Icon name="clock" size={12} /> Deadline {formatDateTime(c.deadlineAt)}
          </Badge>
        ) : null}
      </div>

      <Lifecycle status={c.status} />

      <div className="mt-6 grid gap-6 xl:grid-cols-3">
        <div className="space-y-6 xl:col-span-2">
          <Card>
            <CardHeader title="Terms" description={c.summary} />
            <CardBody className="grid gap-4 md:grid-cols-3">
              <TermBlock letter="WHEN">
                <p className="font-semibold text-ink">{preset.label}</p>
                <p className="text-xs text-ink-muted">
                  {humanize(c.triggerEventType)} event in{' '}
                  <Link to={`/projects/${c.upstreamProjectId}`} className="text-primary-700 underline underline-offset-2 hover:decoration-2">
                    {c.upstreamProject.name}
                  </Link>
                </p>
              </TermBlock>
              <TermBlock letter="IF">
                <ul className="space-y-1 text-xs">
                  <li>Dependency {c.downstreamProject.name} → {c.upstreamProject.name}</li>
                  <li>Severity {c.minSeverity ? `≥ ${humanize(c.minSeverity)}` : 'any'}</li>
                  {c.requireMajorVersionBump ? <li>Major version bump</li> : null}
                  <li>{c.requireFullFunding ? 'Escrow fully funded (confirmed)' : 'Funding not required to trigger'}</li>
                  <li>
                    {c.requiredApprovals} approval(s) within {c.deadlineDays} day(s)
                  </li>
                </ul>
              </TermBlock>
              <TermBlock letter="THEN">
                <p className="font-semibold text-ink">Fund {formatAmount(c.amount, c.tokenSymbol)}</p>
                <p className="text-xs text-ink-muted">
                  to{' '}
                  <Link to={`/projects/${c.downstreamProjectId}`} className="text-primary-700 underline underline-offset-2 hover:decoration-2">
                    {c.downstreamProject.name}
                  </Link>{' '}
                  after an approved migration
                </p>
                <p className="mt-1 text-xs text-ink-muted">
                  Recipient: {c.recipientAddress ? <Mono>{shortAddress(c.recipientAddress)}</Mono> : c.downstreamProject.payoutAddress ? <>payout address <Mono>{shortAddress(c.downstreamProject.payoutAddress)}</Mono></> : 'not set'}
                </p>
              </TermBlock>
            </CardBody>
          </Card>

          <MilestonesCard c={c} />

          {c.triggeredByEvent ? (
            <Card>
              <CardHeader title="Triggering event" />
              <Link to={`/events/${c.triggeredByEvent.id}`} className="flex items-center gap-3 px-5 py-4 hover:bg-surface-muted/70">
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-ink">{c.triggeredByEvent.title}</span>
                  <span className="block text-xs text-ink-muted">
                    {humanize(c.triggeredByEvent.type)} {c.triggeredByEvent.version ? `· ${c.triggeredByEvent.version}` : ''} · {formatDateTime(c.triggeredByEvent.occurredAt)}
                  </span>
                </span>
                <SeverityBadge value={c.triggeredByEvent.severity} />
              </Link>
            </Card>
          ) : null}

          <Card>
            <CardHeader title="Migrations" description="Pull requests submitted as evidence" />
            {c.migrations.length === 0 ? (
              <EmptyState icon="migrations" title="No migration submitted" description={c.status === 'TRIGGERED' ? 'A downstream maintainer can submit the migration PR.' : 'A migration can be submitted once the commitment is triggered.'} />
            ) : (
              <ul className="divide-y divide-line">
                {c.migrations.map((m) => (
                  <li key={m.id}>
                    <Link to={`/migrations/${m.id}`} className="flex items-center gap-3 px-5 py-3 hover:bg-surface-muted/70">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-medium text-ink">{m.title ?? `${m.repositoryFullName}#${m.prNumber}`}</span>
                        <span className="block text-xs text-ink-muted">
                          {m.repositoryFullName}#{m.prNumber} · {c.milestones.length > 1 ? `Milestone ${m.milestoneIndex + 1} · ` : ''}
                          {m.approvals.filter((a) => a.decision === 'APPROVE').length}/{c.milestones.find((ms) => ms.index === m.milestoneIndex)?.requiredApprovals ?? c.requiredApprovals} approvals · {formatDate(m.createdAt)}
                        </span>
                      </span>
                      <ReviewStatusBadge value={m.reviewStatus} />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card>
            <CardHeader title="Executions" description="Settlement of the funds after approval" />
            {c.executions.length === 0 ? (
              <EmptyState icon="executions" title="No execution yet" description="An execution is created when the migration reaches its required approvals." />
            ) : (
              <ul className="divide-y divide-line">
                {c.executions.map((x) => (
                  <li key={x.id}>
                    <Link to={`/executions/${x.id}`} className="flex items-center gap-3 px-5 py-3 hover:bg-surface-muted/70">
                      <span className="min-w-0 flex-1 text-[13px]">
                        <span className="block font-medium text-ink">
                          {formatAmount(x.amount, x.tokenSymbol)}
                          {c.milestones.length > 1 ? <span className="font-normal text-ink-muted"> · milestone {x.milestoneIndex + 1}</span> : null}
                        </span>
                        <span className="block text-xs text-ink-muted">{x.txHash ? `tx ${shortHash(x.txHash)}` : 'No transaction yet'} · {formatDateTime(x.createdAt)}</span>
                      </span>
                      <ExecutionStatusBadge value={x.status} />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <AuditCard id={c.id} />
        </div>

        <div className="space-y-6">
          <FundingCard c={c} canRecord={canSponsor && c.onchainId === null} />
          <OnchainEscrowCard c={c} canSponsor={canSponsor} />
          <Card>
            <CardHeader title="Parties" />
            <CardBody>
              <DescriptionList
                columns={1}
                items={[
                  { label: 'Sponsor', value: <Link className="text-primary-700 underline underline-offset-2 hover:decoration-2" to={`/projects/${c.sponsorProjectId}`}>{c.sponsorProject.name}</Link> },
                  { label: 'Upstream', value: <Link className="text-primary-700 underline underline-offset-2 hover:decoration-2" to={`/projects/${c.upstreamProjectId}`}>{c.upstreamProject.name}</Link> },
                  { label: 'Downstream', value: <Link className="text-primary-700 underline underline-offset-2 hover:decoration-2" to={`/projects/${c.downstreamProjectId}`}>{c.downstreamProject.name}</Link> },
                  { label: 'Created', value: formatDateTime(c.createdAt) },
                  { label: 'Activated', value: formatDateTime(c.activatedAt) },
                  { label: 'Triggered', value: formatDateTime(c.triggeredAt) },
                ]}
              />
            </CardBody>
          </Card>
        </div>
      </div>

      <ConfirmDialog
        open={confirm === 'activate'}
        title="Activate commitment?"
        confirmLabel="Activate"
        pending={transition.isPending}
        error={transition.error}
        onConfirm={() => transition.mutate('activate')}
        onClose={() => {
          setConfirm(null)
          transition.reset()
        }}
      >
        <p>Once active, the terms can no longer be edited and the server evaluates this commitment against every processed event from {c.upstreamProject.name}.</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === 'cancel'}
        title="Cancel commitment?"
        confirmLabel="Cancel commitment"
        danger
        pending={transition.isPending}
        error={transition.error}
        onConfirm={() => transition.mutate('cancel')}
        onClose={() => {
          setConfirm(null)
          transition.reset()
        }}
      >
        <p>The commitment will stop responding to events. This cannot be undone.</p>
      </ConfirmDialog>
      {submitting ? <SubmitMigrationDialog commitment={c} open onClose={() => setSubmitting(false)} /> : null}
    </>
  )
}

function TermBlock({ letter, children }: { letter: string; children: ReactNode }) {
  return (
    <div className="rounded-lg border border-line bg-surface-muted/60 p-3.5 text-[13px]">
      <span className="mb-2 inline-block rounded bg-navy px-1.5 py-0.5 font-mono text-[11px] font-semibold tracking-wider text-white">{letter}</span>
      {children}
    </div>
  )
}

function Lifecycle({ status }: { status: CommitmentDetail['status'] }) {
  const index = LIFECYCLE.findIndex((s) => s.status === status)
  const side = status === 'EXPIRED' || status === 'CANCELLED'
  return (
    <Card className="px-5 py-4">
      {side ? (
        <p className="mb-3 text-[13px] text-ink-muted">
          This commitment ended as <strong className="text-ink">{humanize(status)}</strong>.
        </p>
      ) : null}
      <ol className="flex flex-wrap items-center gap-y-3" aria-label="Commitment lifecycle">
        {LIFECYCLE.map((step, i) => {
          const done = !side && i < index
          const current = !side && i === index
          return (
            <li key={step.status} className="flex items-center" aria-current={current ? 'step' : undefined}>
              <span
                className={cn(
                  'flex items-center gap-2 rounded-full px-2.5 py-1 text-xs font-medium',
                  current ? 'bg-primary-600 text-white' : done ? 'bg-primary-50 text-primary-700' : 'text-ink-subtle',
                )}
              >
                <span className={cn('grid size-4 place-items-center rounded-full text-[10px]', current ? 'bg-white/25' : done ? 'bg-primary-600 text-white' : 'border border-line-strong')}>
                  {done ? <Icon name="check" size={10} /> : i + 1}
                </span>
                {step.label}
              </span>
              {i < LIFECYCLE.length - 1 ? <span aria-hidden="true" className={cn('mx-1.5 h-px w-5', done ? 'bg-primary-600' : 'bg-line-strong')} /> : null}
            </li>
          )
        })}
      </ol>
    </Card>
  )
}

const MILESTONE_TONE: Record<CommitmentDetail['milestones'][number]['status'], 'neutral' | 'blue' | 'success' | 'danger'> = {
  PENDING: 'neutral',
  OPEN: 'blue',
  RELEASED: 'success',
  EXPIRED: 'danger',
}

/**
 * The milestone plan: allocation, deadline and threshold of each milestone,
 * and its released, refunded and remaining amounts (confirmed records only).
 */
function MilestonesCard({ c }: { c: CommitmentDetail }) {
  if (c.milestones.length === 0) return null
  const releaseTx = (index: number) => c.executions.find((x) => x.milestoneIndex === index && x.status === 'CONFIRMED')?.txHash ?? null
  return (
    <Card data-testid="milestones">
      <CardHeader
        title={c.milestones.length > 1 ? `Milestones (${c.milestones.length})` : 'Milestone'}
        description="Each milestone is approved and paid on its own; an expired milestone's unpaid allocation is refundable to the sponsor."
      />
      <ol className="divide-y divide-line">
        {c.milestones.map((m) => (
          <li key={m.index} className="space-y-1.5 px-5 py-3 text-[13px]" data-testid={`milestone-${m.index}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-ink">
                {m.index + 1}. {m.title}
              </span>
              <Badge tone={MILESTONE_TONE[m.status]}>{humanize(m.status)}</Badge>
            </div>
            <p className="text-xs text-ink-muted">
              {formatAmount(m.amount, c.tokenSymbol)} · {m.requiredApprovals} approval(s) · {m.deadlineDays} day(s)
              {m.deadlineAt ? ` · deadline ${formatDateTime(m.deadlineAt)}` : ' after trigger'}
            </p>
            <p className="text-xs text-ink-muted tabular">
              Released {formatAmount(m.releasedAmount)} · refunded {formatAmount(m.refundedAmount)} · remaining {formatAmount(m.remainingAmount)}
              {releaseTx(m.index) ? (
                <>
                  {' · '}
                  <TxHash hash={releaseTx(m.index)!} />
                </>
              ) : null}
            </p>
          </li>
        ))}
      </ol>
    </Card>
  )
}

function FundingCard({ c, canRecord }: { c: CommitmentDetail; canRecord: boolean }) {
  const funding = useQuery({ queryKey: queryKeys.commitments.funding(c.id), queryFn: () => commitmentsApi.funding(c.id) })
  const [recording, setRecording] = useState(false)
  const terminal = ['EXECUTED', 'EXPIRED', 'CANCELLED'].includes(c.status)
  return (
    <Card>
      <CardHeader
        title="Escrow funding"
        actions={canRecord && !terminal ? <Button size="sm" variant="secondary" onClick={() => setRecording(true)}>Record deposit</Button> : null}
      />
      <CardBody>
        <QueryView query={funding} loading={<LoadingRows rows={2} />}>
          {(f) => (
            <div className="space-y-4">
              <div>
                <div className="flex items-baseline justify-between text-[13px]">
                  <span className="text-ink-muted">Confirmed on-chain</span>
                  <span className="font-semibold text-ink tabular">
                    {formatAmount(f.confirmedAmount)} / {formatAmount(f.amount, f.tokenSymbol)}
                  </span>
                </div>
                <Meter className="mt-2" tone="teal" value={Number(f.confirmedAmount)} max={Number(f.amount)} label="Confirmed funding" />
              </div>
              <DescriptionList
                columns={2}
                items={[
                  { label: 'Pending confirmation', value: formatAmount(f.pendingAmount, f.tokenSymbol) },
                  { label: 'Funding gap', value: formatAmount(f.fundingGap, f.tokenSymbol) },
                ]}
              />
              {f.balances ? (
                <div data-testid="escrow-balances">
                  <DescriptionList
                    columns={3}
                    items={[
                      { label: 'Deposited', value: formatAmount(f.balances.deposited) },
                      { label: 'Released', value: formatAmount(f.balances.released) },
                      { label: 'Refunded', value: formatAmount(f.balances.refunded) },
                      { label: 'Locked', value: formatAmount(f.balances.locked) },
                      { label: 'Refundable', value: formatAmount(f.balances.unlocked) },
                      { label: 'Held', value: formatAmount(f.balances.held) },
                    ]}
                  />
                  {!f.balances.invariantHolds ? (
                    <Alert tone="danger" className="mt-3">
                      Confirmed records do not add up: deposited ≠ released + refunded + held. Rescan the chain before acting on these balances.
                    </Alert>
                  ) : null}
                </div>
              ) : null}
              {c.fundingStatus !== 'FUNDED' ? (
                <p className="text-xs text-ink-muted">A commitment is shown as funded only after deposits are confirmed on-chain. Recorded transactions stay pending until then.</p>
              ) : null}
            </div>
          )}
        </QueryView>
      </CardBody>
      {c.escrowRecords.length > 0 ? (
        <ul className="divide-y divide-line border-t border-line">
          {c.escrowRecords.map((r) => (
            <li key={r.id} className="px-5 py-3 text-[13px]">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-ink">
                  {humanize(r.type)} {formatAmount(r.amount, r.tokenSymbol)}
                </span>
                <EscrowStatusBadge value={r.status} />
              </div>
              <p className="mt-1 text-xs text-ink-muted">
                {r.txHash ? <TxHash hash={r.txHash} /> : 'No transaction hash'} · {formatDateTime(r.createdAt)}
              </p>
            </li>
          ))}
        </ul>
      ) : null}
      {recording ? <RecordDepositDialog c={c} onClose={() => setRecording(false)} /> : null}
    </Card>
  )
}

function RecordDepositDialog({ c, onClose }: { c: CommitmentDetail; onClose: () => void }) {
  const qc = useQueryClient()
  const { user } = useAuth()
  const [amount, setAmount] = useState('')
  const [txHash, setTxHash] = useState('')
  const [fromAddress, setFromAddress] = useState(user?.walletAddress ?? '')
  const [err, setErr] = useState<string | null>(null)
  const record = useMutation({
    mutationFn: () => escrowApi.recordDeposit({ commitmentId: c.id, amount: amount.trim(), txHash: txHash.trim().toLowerCase(), fromAddress: fromAddress.trim().toLowerCase() }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: queryKeys.commitments.all })
      onClose()
    },
  })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!/^\d{1,20}(\.\d{1,18})?$/.test(amount.trim()) || !/[1-9]/.test(amount)) return setErr('Enter a positive amount.')
    if (!/^0x[0-9a-fA-F]{64}$/.test(txHash.trim())) return setErr('Enter a 0x-prefixed 64-character transaction hash.')
    if (!/^0x[0-9a-fA-F]{40}$/.test(fromAddress.trim())) return setErr('Enter the sending wallet address.')
    setErr(null)
    record.mutate()
  }
  return (
    <Dialog open onClose={onClose} title="Record escrow deposit" description="Registers a deposit transaction you already sent.">
      <form onSubmit={submit} className="space-y-4" noValidate>
        <Alert tone="warning" title="Recorded as pending">
          The deposit does not count towards funding until it is confirmed on-chain. When on-chain escrow is configured, NEXORA confirms it automatically once its Deposited event is in a final block; a transaction without a matching deposit is marked failed.
        </Alert>
        <Field label={`Amount (${c.tokenSymbol})`} required>
          {(p) => <Input {...p} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />}
        </Field>
        <Field label="Transaction hash" required>
          {(p) => <Input {...p} className="font-mono" value={txHash} onChange={(e) => setTxHash(e.target.value)} placeholder="0x…" />}
        </Field>
        <Field label="From address" required>
          {(p) => <Input {...p} className="font-mono" value={fromAddress} onChange={(e) => setFromAddress(e.target.value)} />}
        </Field>
        {err ? <Alert tone="danger">{err}</Alert> : null}
        <MutationError error={record.error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={record.isPending}>
            Record as pending
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

function AuditCard({ id }: { id: string }) {
  const audit = useQuery({ queryKey: queryKeys.commitments.audit(id), queryFn: () => commitmentsApi.audit(id) })
  return (
    <Card>
      <CardHeader title="Audit trail" description="Every state change, recorded by the server" />
      <QueryView query={audit} loading={<LoadingRows rows={3} />}>
        {(entries) =>
          entries.length === 0 ? (
            <p className="px-5 py-6 text-center text-[13px] text-ink-muted">No entries.</p>
          ) : (
            <ol className="space-y-0 px-5 py-4">
              {entries.map((e, i) => (
                <li key={e.id} className="relative flex gap-3 pb-4 last:pb-0">
                  {i < entries.length - 1 ? <span aria-hidden="true" className="absolute top-4 left-[5px] h-full w-px bg-line" /> : null}
                  <span className="relative mt-1.5 size-[11px] shrink-0 rounded-full border-2 border-primary-600 bg-surface" />
                  <div className="text-[13px]">
                    <p className="font-medium text-ink">{humanize(e.action.replace(/^commitment\./, '').replace(/\./g, ' '))}</p>
                    <p className="text-xs text-ink-muted">
                      {formatDateTime(e.createdAt)} · {e.actor ? `by ${displayUser(e.actor)}` : 'by the system'}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          )
        }
      </QueryView>
    </Card>
  )
}

