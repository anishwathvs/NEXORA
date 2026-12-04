import { useWallet } from '../../lib/chain/context'
import type { TxPhase } from '../../lib/chain/useWalletTx'
import { explorerTxUrl } from '../../lib/chain/wallet'
import { Alert, Icon, Spinner } from '../ui'

export function TxHash({ hash }: { hash: string }) {
  const { chain } = useWallet()
  const url = explorerTxUrl(chain ?? undefined, hash)
  const short = `${hash.slice(0, 10)}…${hash.slice(-8)}`
  return url ? (
    <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono text-[12px] text-primary-700 hover:underline" title={hash}>
      {short} <Icon name="external" size={12} />
    </a>
  ) : (
    <span className="font-mono text-[12px] text-ink" title={hash}>
      {short}
    </span>
  )
}

/** Progress of a wallet transaction; never claims NEXORA has recorded it. */
export function TxStatus({ state, label }: { state: TxPhase; label: string }) {
  switch (state.phase) {
    case 'idle':
      return null
    case 'wallet':
      return (
        <Alert tone="info">
          <span className="inline-flex items-center gap-2">
            <Spinner size={14} /> {label}: confirm the request in your wallet.
          </span>
        </Alert>
      )
    case 'pending':
      return (
        <Alert tone="info">
          <span className="inline-flex flex-wrap items-center gap-2">
            <Spinner size={14} /> {label}: sent, waiting to be included in a block. <TxHash hash={state.hash} />
          </span>
        </Alert>
      )
    case 'mined':
      return (
        <Alert tone="success">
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
          <span className="inline-flex flex-wrap items-center gap-2">
            {label} failed: {state.error} {state.hash ? <TxHash hash={state.hash} /> : null}
          </span>
        </Alert>
      )
  }
}
