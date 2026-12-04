import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { TxHash, TxStatus } from '../../components/chain/TxStatus'
import { Alert, Badge, Button, Card, CardBody, CardHeader, DescriptionList, Field, Input, LoadingRows, Mono, Select } from '../../components/ui'
import { QueryView } from '../../components/QueryView'
import { chainApi } from '../../lib/api/chain'
import { queryKeys } from '../../lib/api/queryKeys'
import type { CommitmentDetail, OnchainActivity, OnchainStatus, RegistrationPlan, RegisterParams } from '../../lib/api/types'
import { CommitmentRegistryAbi, EscrowManagerAbi, MockERC20Abi } from '../../lib/chain/abi.generated'
import { useWallet } from '../../lib/chain/context'
import { readContract } from '../../lib/chain/signer'
import { useWalletTx } from '../../lib/chain/useWalletTx'
import { formatUnits, parseUnits } from '../../lib/chain/wallet'
import { formatDateTime, humanize, shortAddress } from '../../lib/format'
import { useNow } from '../../lib/hooks'

const STATUS_TONE: Record<OnchainStatus, 'neutral' | 'blue' | 'teal' | 'success' | 'warning' | 'danger'> = {
  REGISTERED: 'neutral',
  ACTIVE: 'blue',
  TRIGGERED: 'teal',
  EXECUTED: 'success',
  CANCELLED: 'warning',
  EXPIRED: 'danger',
}

/**
 * On-chain side of a commitment: registration in CommitmentRegistry and the
 * EscrowManager account. Every state shown here comes from the backend's
 * listener (final blocks only) or from a direct contract read; wallet
 * transactions are shown as pending until the listener records them.
 */
export function OnchainEscrowCard({ c, canSponsor }: { c: CommitmentDetail; canSponsor: boolean }) {
  const wallet = useWallet()
  const qc = useQueryClient()
  const activity = useQuery({
    queryKey: queryKeys.chain.activity(c.id),
    queryFn: () => chainApi.activity(c.id),
    enabled: wallet.enabled,
    refetchInterval: 10_000,
  })

  // When the listener records something new, refresh the commitment itself.
  const seen = useRef<number | null>(null)
  const count = activity.data ? activity.data.logs.length + activity.data.transactions.filter((t) => t.status === 'CONFIRMED').length : null
  useEffect(() => {
    if (count === null) return
    if (seen.current !== null && seen.current !== count) {
      void qc.invalidateQueries({ queryKey: queryKeys.commitments.all })
      void qc.invalidateQueries({ queryKey: queryKeys.chain.wallet })
    }
    seen.current = count
  }, [count, qc])

  if (!wallet.chain) return null
  if (!wallet.enabled)
    return (
      <Card>
        <CardHeader title="On-chain escrow" />
        <CardBody>
          <p className="text-[13px] text-ink-muted">On-chain escrow is not configured on this NEXORA server. Funding can only be recorded, and stays pending.</p>
        </CardBody>
      </Card>
    )
  return (
    <Card data-testid="onchain-escrow">
      <CardHeader title="On-chain escrow" description={`${wallet.chain.chainName} · chain ${wallet.chain.chainId}`} />
      <QueryView query={activity} loading={<CardBody><LoadingRows rows={3} /></CardBody>}>
        {(a) => (a.linked ? <Linked c={c} a={a} /> : <Unlinked c={c} a={a} canSponsor={canSponsor} />)}
      </QueryView>
    </Card>
  )
}

function WalletGate() {
  const w = useWallet()
  if (w.ready) return null
  return (
    <Alert tone="warning">
      <span className="block">{w.notReadyReason}</span>
      {w.available && w.account && w.matchesUser && !w.onExpectedChain ? (
        <Button size="sm" variant="secondary" className="mt-2" loading={w.switching} onClick={() => void w.switchNetwork()}>
          Switch to {w.chain?.chainName}
        </Button>
      ) : null}
      {w.switchError ? <span className="mt-1 block">{w.switchError}</span> : null}
    </Alert>
  )
}

function Unlinked({ c, a, canSponsor }: { c: CommitmentDetail; a: OnchainActivity; canSponsor: boolean }) {
  const w = useWallet()
  const [parent, setParent] = useState('')
  const [parentMilestone, setParentMilestone] = useState(0)
  const [planning, setPlanning] = useState(false)
  const plan = useQuery({
    queryKey: queryKeys.chain.registration(c.id, parent || undefined, parentMilestone),
    queryFn: () => chainApi.registration(c.id, parent || undefined, parentMilestone),
    enabled: planning,
  })
  const tx = useWalletTx()
  const terminal = ['EXECUTED', 'EXPIRED', 'CANCELLED'].includes(c.status)
  const pendingRegistration = a.logs.find((l) => l.eventName === 'CommitmentRegistered' && l.outcome === 'REJECTED')

  const register = (params: RegisterParams, p: RegistrationPlan) => {
    const base = { ...params, amount: BigInt(params.amount), settlementWindow: BigInt(params.settlementWindow), parentId: BigInt(params.parentId) }
    if (p.function === 'register' || !p.milestones)
      return tx.send({ address: w.chain!.contracts!.CommitmentRegistry, abi: CommitmentRegistryAbi, fn: 'register', args: [base] })
    // With a milestone plan the registry derives the window and threshold.
    return tx.send({
      address: w.chain!.contracts!.CommitmentRegistry,
      abi: CommitmentRegistryAbi,
      fn: 'registerWithMilestones',
      args: [
        { ...base, settlementWindow: 0n, requiredApprovals: 0 },
        p.milestones.map((m) => ({ amount: BigInt(m.amount), settlementWindow: BigInt(m.settlementWindow), requiredApprovals: m.requiredApprovals })),
        BigInt(p.parentMilestone),
      ],
    })
  }
  const parentCandidate = (p: RegistrationPlan) => p.parentCandidates.find((pc) => pc.id === parent)

  return (
    <CardBody className="space-y-4 text-[13px]">
      <p className="text-ink-muted">
        Not registered on-chain. Registering creates the commitment in the CommitmentRegistry under your wallet; NEXORA links it only after
        checking every term against this commitment in a final block.
      </p>
      {pendingRegistration ? (
        <Alert tone="danger" title="A registration was rejected">
          {pendingRegistration.detail}
        </Alert>
      ) : null}
      {canSponsor && !terminal ? (
        <>
          <WalletGate />
          {!planning ? (
            <Button icon="link" disabled={!w.ready} onClick={() => setPlanning(true)}>
              Register on-chain
            </Button>
          ) : (
            <QueryView query={plan} loading={<LoadingRows rows={2} />}>
              {(p) => (
                <div className="space-y-3">
                  {p.parentCandidates.length > 0 && c.triggerEventType === 'MIGRATION_COMPLETED' ? (
                    <Field label="Chain reaction parent (optional)" hint="Trigger this commitment on-chain when the parent is executed.">
                      {(f) => (
                        <Select
                          {...f}
                          value={parent}
                          onChange={(e) => {
                            setParent(e.target.value)
                            setParentMilestone(0)
                          }}
                        >
                          <option value="">No parent</option>
                          {p.parentCandidates.map((pc) => (
                            <option key={pc.id} value={pc.id}>
                              #{pc.onchainId} · {pc.title}
                            </option>
                          ))}
                        </Select>
                      )}
                    </Field>
                  ) : null}
                  {parent && (parentCandidate(p)?.milestones.length ?? 0) > 1 ? (
                    <Field label="Activate after" hint="Trigger when the chosen parent milestone is released, or when the parent is fully executed.">
                      {(f) => (
                        <Select {...f} value={String(parentMilestone)} onChange={(e) => setParentMilestone(Number(e.target.value))}>
                          <option value="0">The whole parent commitment is executed</option>
                          {parentCandidate(p)!.milestones.map((m) => (
                            <option key={m.index} value={m.index + 1}>
                              Parent milestone {m.index + 1}: {m.title}
                            </option>
                          ))}
                        </Select>
                      )}
                    </Field>
                  ) : null}
                  {p.blockers.length > 0 ? (
                    <Alert tone="warning" title="Cannot register yet">
                      <ul className="list-disc pl-4">
                        {p.blockers.map((b) => (
                          <li key={b}>{b}</li>
                        ))}
                      </ul>
                    </Alert>
                  ) : null}
                  {p.params && p.token ? (
                    <DescriptionList
                      columns={1}
                      items={[
                        { label: 'Amount', value: `${formatUnits(BigInt(p.params.amount), p.token.decimals)} ${p.token.symbol}` },
                        { label: 'Recipient', value: <Mono>{p.params.recipient}</Mono> },
                        { label: 'Approvers', value: `${p.params.requiredApprovals} of ${p.params.approvers.length}: ${p.params.approvers.map(shortAddress).join(', ')}` },
                        { label: 'Settlement window', value: `${Number(p.params.settlementWindow) / 86400} day(s)` },
                      ]}
                    />
                  ) : null}
                  {p.milestones && p.milestones.length > 1 && p.token ? (
                    <ol className="space-y-1 rounded-lg border border-line p-3" data-testid="registration-milestones">
                      {p.milestones.map((m, i) => (
                        <li key={i} className="flex justify-between gap-2">
                          <span>
                            {i + 1}. {m.title}
                          </span>
                          <span className="text-ink-muted">
                            {formatUnits(BigInt(m.amount), p.token!.decimals)} {p.token!.symbol} · {Number(m.settlementWindow) / 86400} day(s) · {m.requiredApprovals} approval(s)
                          </span>
                        </li>
                      ))}
                    </ol>
                  ) : null}
                  <div className="flex gap-2">
                    <Button
                      icon="link"
                      disabled={!p.ready || !p.params || !w.ready || tx.active || tx.state.phase === 'mined'}
                      loading={tx.active}
                      onClick={() => p.params && void register(p.params, p)}
                    >
                      Sign registration
                    </Button>
                    <Button variant="ghost" onClick={() => setPlanning(false)} disabled={tx.active}>
                      Close
                    </Button>
                  </div>
                </div>
              )}
            </QueryView>
          )}
          <TxStatus state={tx.state} label="Registration" />
        </>
      ) : null}
      <ActivityList a={a} />
    </CardBody>
  )
}

function Linked({ c, a }: { c: CommitmentDetail; a: OnchainActivity }) {
  const w = useWallet()
  const o = a.onchain
  const isOwner = Boolean(w.account && o.owner && w.account === o.owner)
  const escrowAddress = w.chain!.contracts!.EscrowManager
  const token = c.tokenAddress
  const onchainId = o.id ? BigInt(o.id) : null

  const reads = useQuery({
    queryKey: [...queryKeys.chain.wallet, 'escrow', o.id, w.account, token],
    enabled: Boolean(w.provider && w.onExpectedChain && onchainId !== null && token),
    refetchInterval: 15_000,
    queryFn: async () => {
      const p = w.provider!
      const [held, decimals, symbol] = await Promise.all([
        readContract<bigint>(p, escrowAddress, EscrowManagerAbi, 'heldBalance', [onchainId]),
        readContract<bigint>(p, token!, MockERC20Abi, 'decimals'),
        readContract<string>(p, token!, MockERC20Abi, 'symbol'),
      ])
      const [allowance, balance] = w.account
        ? await Promise.all([
            readContract<bigint>(p, token!, MockERC20Abi, 'allowance', [w.account, escrowAddress]),
            readContract<bigint>(p, token!, MockERC20Abi, 'balanceOf', [w.account]),
          ])
        : [0n, 0n]
      return { held, decimals: Number(decimals), symbol, allowance, balance }
    },
  })

  const total = o.amount ? BigInt(o.amount) : 0n
  const expiresAt = o.settlementExpiresAt ? new Date(o.settlementExpiresAt).getTime() : null
  const now = useNow()
  const windowOpen = expiresAt === null || now <= expiresAt
  const units = (v: string) => (reads.data ? (parseUnits(v, reads.data.decimals) ?? 0n) : 0n)
  // Still to deposit: allocations of milestones not yet settled, less what is held.
  const openAllocations = c.milestones.filter((m) => m.status === 'PENDING' || m.status === 'OPEN').reduce((sum, m) => sum + units(m.amount), 0n)
  const remaining = reads.data ? (() => {
    const r = (c.milestones.length > 0 ? openAllocations : total) - reads.data.held
    const cap = total - reads.data.held // the contract's own limit
    return r < cap ? (r > 0n ? r : 0n) : cap
  })() : null
  const canDeposit = isOwner && (o.status === 'REGISTERED' || o.status === 'ACTIVE' || (o.status === 'TRIGGERED' && windowOpen)) && remaining !== null && remaining > 0n
  // Expired milestones (or open ones past their deadline, which refund() expires first) free their unpaid allocation.
  const refundable = c.milestones
    .filter((m) => m.status === 'EXPIRED' || (m.status === 'OPEN' && m.deadlineAt !== null && now > new Date(m.deadlineAt).getTime()))
    .reduce((sum, m) => sum + units(m.remainingAmount), 0n)
  const refundAmount = reads.data ? (o.status === 'CANCELLED' ? reads.data.held : refundable < reads.data.held ? refundable : reads.data.held) : 0n
  const canRefund =
    isOwner && reads.data !== undefined && refundAmount > 0n && (o.status === 'CANCELLED' || o.status === 'EXPIRED' || o.status === 'EXECUTED' || o.status === 'TRIGGERED')

  return (
    <CardBody className="space-y-4 text-[13px]">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="navy">On-chain #{o.id}</Badge>
        {o.status ? <Badge tone={STATUS_TONE[o.status]}>{humanize(o.status)}</Badge> : null}
        {o.parentId ? <Badge tone="outline">Parent #{o.parentId}</Badge> : null}
      </div>
      <DescriptionList
        columns={1}
        items={[
          { label: 'Owner', value: <Mono>{o.owner ? shortAddress(o.owner) : '—'}</Mono> },
          {
            label: 'Held in escrow (contract read)',
            value: reads.data ? `${formatUnits(reads.data.held, reads.data.decimals)} / ${formatUnits(total, reads.data.decimals)} ${reads.data.symbol}` : w.onExpectedChain ? '…' : 'Connect to the configured network to read',
          },
          { label: 'Approvers', value: `${c.requiredApprovals} of ${o.approvers.length}: ${o.approvers.map(shortAddress).join(', ')}` },
          ...(o.settlementExpiresAt ? [{ label: 'Settlement window ends', value: formatDateTime(o.settlementExpiresAt) }] : []),
          ...(o.registeredTxHash ? [{ label: 'Registration', value: <TxHash hash={o.registeredTxHash} /> }] : []),
        ]}
      />
      {isOwner || !w.account ? <WalletGate /> : <p className="text-xs text-ink-muted">Only the registering wallet ({shortAddress(o.owner)}) can deposit, activate, cancel or refund.</p>}
      {isOwner && w.ready ? (
        <OwnerActions
          c={c}
          a={a}
          canDeposit={canDeposit}
          canRefund={canRefund}
          refundAmount={refundAmount}
          reads={reads.data}
          remaining={remaining}
          onDone={() => void reads.refetch()}
        />
      ) : null}
      <ActivityList a={a} />
    </CardBody>
  )
}

function OwnerActions({
  c,
  a,
  canDeposit,
  canRefund,
  refundAmount,
  reads,
  remaining,
  onDone,
}: {
  c: CommitmentDetail
  a: OnchainActivity
  canDeposit: boolean
  canRefund: boolean
  refundAmount: bigint
  reads: { held: bigint; decimals: number; symbol: string; allowance: bigint; balance: bigint } | undefined
  remaining: bigint | null
  onDone: () => void
}) {
  const w = useWallet()
  const registry = w.chain!.contracts!.CommitmentRegistry
  const escrow = w.chain!.contracts!.EscrowManager
  const id = BigInt(a.onchain.id!)
  const status = a.onchain.status
  const [typed, setAmount] = useState<string | null>(null)
  const amount = typed ?? (reads && remaining !== null ? formatUnits(remaining, reads.decimals) : '')
  const [amountError, setAmountError] = useState<string | null>(null)
  const lifecycle = useWalletTx(onDone)
  const approve = useWalletTx(onDone)
  const deposit = useWalletTx(onDone)
  const refund = useWalletTx(onDone)
  const [confirmCancel, setConfirmCancel] = useState(false)

  const units = reads ? parseUnits(amount, reads.decimals) : null
  const validate = () => {
    if (!reads || remaining === null) return null
    if (units === null || units <= 0n) return setAmountError(`Enter a positive amount with at most ${reads.decimals} decimals.`), null
    if (units > remaining) return setAmountError(`At most ${formatUnits(remaining, reads.decimals)} ${reads.symbol} is still needed by unsettled milestones.`), null
    if (units > reads.balance) return setAmountError(`Your wallet holds ${formatUnits(reads.balance, reads.decimals)} ${reads.symbol}.`), null
    setAmountError(null)
    return units
  }
  const needsApproval = reads !== undefined && units !== null && units > reads.allowance

  return (
    <div className="space-y-3 rounded-lg border border-line bg-surface-muted/50 p-3.5">
      <p className="text-xs font-medium text-ink-muted">Owner actions (your wallet signs these)</p>
      <div className="flex flex-wrap gap-2">
        {status === 'REGISTERED' ? (
          <Button size="sm" icon="check" loading={lifecycle.active} onClick={() => void lifecycle.send({ address: registry, abi: CommitmentRegistryAbi, fn: 'activate', args: [id] })}>
            Activate on-chain
          </Button>
        ) : null}
        {status === 'REGISTERED' || status === 'ACTIVE' ? (
          confirmCancel ? (
            <>
              <Button size="sm" variant="danger" loading={lifecycle.active} onClick={() => void lifecycle.send({ address: registry, abi: CommitmentRegistryAbi, fn: 'cancel', args: [id] }).then(() => setConfirmCancel(false))}>
                Confirm on-chain cancel
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmCancel(false)}>
                Keep
              </Button>
            </>
          ) : (
            <Button size="sm" variant="danger" onClick={() => setConfirmCancel(true)}>
              Cancel on-chain
            </Button>
          )
        ) : null}
        {canRefund ? (
          <Button size="sm" variant="secondary" loading={refund.active} onClick={() => void refund.send({ address: escrow, abi: EscrowManagerAbi, fn: 'refund', args: [id] })}>
            Refund {reads ? `${formatUnits(refundAmount, reads.decimals)} ${reads.symbol}` : ''}
          </Button>
        ) : null}
      </div>
      <TxStatus state={lifecycle.state} label="Commitment update" />
      <TxStatus state={refund.state} label="Refund" />

      {canDeposit && reads ? (
        <div className="space-y-2">
          <Field label={`Deposit amount (${reads.symbol})`} hint={`Wallet balance ${formatUnits(reads.balance, reads.decimals)} · allowance ${formatUnits(reads.allowance, reads.decimals)}`} error={amountError ?? undefined}>
            {(f) => <Input {...f} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />}
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant={needsApproval ? 'primary' : 'secondary'}
              disabled={!needsApproval || approve.active || deposit.active}
              loading={approve.active}
              onClick={() => {
                const v = validate()
                if (v !== null) void approve.send({ address: c.tokenAddress!, abi: MockERC20Abi, fn: 'approve', args: [escrow, v] })
              }}
            >
              1. Approve {reads.symbol}
            </Button>
            <Button
              size="sm"
              disabled={needsApproval || approve.active || deposit.active}
              loading={deposit.active}
              onClick={() => {
                const v = validate()
                if (v !== null) void deposit.send({ address: escrow, abi: EscrowManagerAbi, fn: 'deposit', args: [id, v] })
              }}
            >
              2. Deposit
            </Button>
          </div>
        </div>
      ) : null}
      {/* Outside the form: the status stays visible once the escrow is full. */}
      <TxStatus state={approve.state} label="Token approval" />
      <TxStatus state={deposit.state} label="Deposit" />
    </div>
  )
}

function ActivityList({ a }: { a: OnchainActivity }) {
  const rows = [
    ...a.logs.map((l) => ({ key: `l${l.id}`, at: l.processedAt, label: l.eventName.replace(/^Commitment/, '').replace(/([a-z])([A-Z])/g, '$1 $2'), hash: l.txHash, tone: l.outcome, detail: `block ${l.blockNumber}${l.detail && l.outcome !== 'APPLIED' ? ` · ${l.detail}` : ''}` })),
    ...a.transactions.map((t) => ({ key: `t${t.id}`, at: t.createdAt, label: `NEXORA ${humanize(t.kind).toLowerCase()} transaction`, hash: t.txHash, tone: t.status, detail: t.error ?? (t.blockNumber ? `block ${t.blockNumber}` : '') })),
  ].sort((x, y) => x.at.localeCompare(y.at))
  if (rows.length === 0) return <p className="text-xs text-ink-muted">No on-chain activity recorded yet.</p>
  const tone = (t: string) => (t === 'APPLIED' || t === 'CONFIRMED' ? 'success' : t === 'REJECTED' || t === 'FAILED' ? 'danger' : t === 'IGNORED' ? 'neutral' : 'warning')
  const text = (t: string) => (t === 'APPLIED' || t === 'CONFIRMED' ? 'Confirmed' : t === 'SUBMITTED' || t === 'PENDING' ? 'Pending' : humanize(t))
  return (
    <div>
      <p className="mb-2 text-xs font-medium text-ink-muted">Recorded activity (final blocks)</p>
      <ul className="divide-y divide-line rounded-lg border border-line">
        {rows.map((r) => (
          <li key={r.key} className="flex items-start justify-between gap-2 px-3 py-2">
            <span className="min-w-0">
              <span className="block font-medium text-ink">{r.label}</span>
              <span className="block text-xs break-words text-ink-muted">
                {r.hash ? <TxHash hash={r.hash} /> : null} {r.detail}
              </span>
            </span>
            <Badge tone={tone(r.tone)}>{text(r.tone)}</Badge>
          </li>
        ))}
      </ul>
    </div>
  )
}
