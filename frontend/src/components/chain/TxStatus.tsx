import type React from 'react'
import { useWallet } from '../../lib/chain/context'
import { txStep, type TxStep } from '../../lib/chain/txStep'
import type { TxPhase } from '../../lib/chain/useWalletTx'
import { explorerTxUrl } from '../../lib/chain/wallet'
import { Alert, Icon, Spinner } from '../ui'

export function TxHash({ hash }: { hash: string }) {
  const { chain } = useWallet()
  const url = explorerTxUrl(chain ?? undefined, hash)
  const short = `${hash.slice(0, 10)}…${hash.slice(-8)}`
  return url ? (
    <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono text-[12px] text-primary-700 underline underline-offset-2 hover:decoration-2" title={hash}>
      {short} <Icon name="external" size={12} />
    </a>
  ) : (
    <span className="font-mono text-[12px] text-ink" title={hash}>
      {short}
    </span>
  )
}

const STEPS: TxStep[] = ['Pending', 'Submitted', 'Confirmed']

function Steps({ step }: { step: TxStep }) {
  const at = STEPS.indexOf(step)
  return (
    <ol className="mb-1.5 flex flex-wrap items-center gap-1.5 text-[11.5px] font-medium" aria-label="Transaction progress" data-testid="tx-steps">
      {(step === 'Failed' ? ['Pending', 'Submitted', 'Failed'] : STEPS).map((s, i) => (
        <li key={s} className="inline-flex items-center gap-1.5" aria-current={s === step ? 'step' : undefined}>
          {i > 0 ? <span aria-hidden className="text-ink-muted">→</span> : null}
          <span className={s === step ? 'text-ink underline underline-offset-2' : i < at || step === 'Failed' ? 'text-ink' : 'text-ink-muted'}>{s}</span>
        </li>
      ))}
    </ol>
  )
}

/**
 * Progress of a wallet transaction; never claims NEXORA has recorded it unless
 * told. The wrapper is a live region that stays mounted (and takes no space
 * while empty), so screen readers announce every phase change; a failure is
 * an alert.
 */
export function TxStatus({ state, label, confirmed = false }: { state: TxPhase; label: string; confirmed?: boolean }) {
  return (
    <div role="status" aria-live="polite" className="empty:absolute" data-testid={`tx-status-${label}`}>
      <TxStatusContent state={state} label={label} confirmed={confirmed} />
    </div>
  )
}

function TxStatusContent({ state, label, confirmed }: { state: TxPhase; label: string; confirmed: boolean }) {
  const step = txStep(state, confirmed)
  if (!step) return null
  if (state.phase === 'mined' && confirmed)
    return (
      <Alert tone="success" live={false}>
        <Steps step={step} />
        <span className="inline-flex flex-wrap items-center gap-2">
          {label}: confirmed and recorded by NEXORA (block {state.blockNumber}). <TxHash hash={state.hash} />
        </span>
      </Alert>
    )
  return <TxStatusBody state={state} label={label} steps={<Steps step={step} />} />
}

function TxStatusBody({ state, label, steps }: { state: TxPhase; label: string; steps: React.ReactNode }) {
  switch (state.phase) {
    case 'idle':
      return null
    case 'wallet':
      return (
        <Alert tone="info" live={false}>
          {steps}
          <span className="inline-flex items-center gap-2">
            <Spinner size={14} /> {label}: confirm the request in your wallet.
          </span>
        </Alert>
      )
    case 'pending':
      return (
        <Alert tone="info" live={false}>
          {steps}
          <span className="inline-flex flex-wrap items-center gap-2">
            <Spinner size={14} /> {label}: sent, waiting to be included in a block. <TxHash hash={state.hash} />
          </span>
        </Alert>
      )
    case 'mined':
      return (
        <Alert tone="warning" live={false}>
          {steps}
          <span className="inline-flex flex-wrap items-center gap-2">
            {label}: included in block {state.blockNumber}. <TxHash hash={state.hash} />
          </span>
          <span className="mt-1 block text-[12.5px]">
            Pending confirmation — NEXORA records it once the block is final.
          </span>
        </Alert>
      )
    case 'failed':
      return (
        <Alert tone="danger">
          {steps}
          <span className="inline-flex flex-wrap items-center gap-2">
            {label} failed: {state.error} {state.hash ? <TxHash hash={state.hash} /> : null}
          </span>
        </Alert>
      )
  }
}
