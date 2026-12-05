import { useMutation, useQueryClient } from '@tanstack/react-query'
import { chainApi } from '../../lib/api/chain'
import { ApiError } from '../../lib/api/client'
import { queryKeys } from '../../lib/api/queryKeys'
import { useWallet } from '../../lib/chain/context'
import { useTokenBalance } from '../../lib/chain/useTokenBalance'
import { Badge, Button, Icon } from '../ui'
import { TxHash } from './TxStatus'

/** Network of the connected wallet against the chain NEXORA is configured for. */
export function NetworkBadge() {
  const w = useWallet()
  if (!w.chain) return null
  const label = `${w.chain.chainName} · ${w.chain.chainId}`
  if (!w.enabled)
    return (
      // No network name in the badge itself: nothing runs on that chain, so a
      // public deployment must not read as connected to it.
      <Badge tone="outline" className="hidden sm:inline-flex" title={`On-chain escrow (${label}) is not configured on this server`}>
        Off-chain only
      </Badge>
    )
  if (!w.available || !w.account || w.walletChainId === null)
    return (
      <Badge tone="outline" className="hidden sm:inline-flex" title="Chain NEXORA settles on">
        {label}
      </Badge>
    )
  if (w.onExpectedChain)
    return (
      <Badge tone="success" className="hidden sm:inline-flex" title="Your wallet is on the configured network">
        {label}
      </Badge>
    )
  return (
    <span className="hidden items-center gap-2 sm:inline-flex">
      <Badge tone="warning" title={w.switchError ?? `Your wallet is on chain ${w.walletChainId}`}>
        Wrong network · {w.walletChainId}
      </Badge>
      <Button size="sm" variant="secondary" loading={w.switching} onClick={() => void w.switchNetwork()}>
        Switch to {w.chain.chainName}
      </Button>
    </span>
  )
}

/** Account-menu section: network, token balance, faucet, disconnect. */
export function WalletMenuSection({ onDone }: { onDone: () => void }) {
  const w = useWallet()
  const qc = useQueryClient()
  const balance = useTokenBalance()
  const faucet = useMutation({
    mutationFn: chainApi.faucet,
    onSuccess: () => {
      // The mint is included within seconds; refresh the balance a few times.
      for (const delay of [3000, 8000, 20000])
        setTimeout(() => void qc.invalidateQueries({ queryKey: queryKeys.chain.wallet }), delay)
    },
  })
  if (!w.chain) return null
  return (
    <>
      <div className="my-1 border-t border-line" />
      <div className="space-y-2 px-3 py-2 text-[13px]">
        <div className="flex items-center justify-between gap-2">
          <span className="text-ink-muted">Wallet network</span>
          <span className="font-medium text-ink">
            {w.walletChainId === null ? 'Not connected' : w.onExpectedChain ? w.chain.chainName : `Chain ${w.walletChainId}`}
          </span>
        </div>
        {w.enabled && w.chain.testToken ? (
          <div className="flex items-center justify-between gap-2">
            <span className="text-ink-muted">Test token balance</span>
            <span className="font-mono text-ink" data-testid="token-balance">
              {!w.onExpectedChain ? '—' : balance.formatted ?? (balance.error ? 'Unavailable' : '…')}
            </span>
          </div>
        ) : null}
        {w.enabled && !w.onExpectedChain && w.account ? (
          <Button size="sm" variant="secondary" className="w-full" loading={w.switching} onClick={() => void w.switchNetwork()}>
            Switch to {w.chain.chainName}
          </Button>
        ) : null}
        {w.switchError ? <p className="text-[12px] text-danger-700">{w.switchError}</p> : null}
        {w.chain.faucet.available ? (
          <Button
            size="sm"
            variant="secondary"
            className="w-full"
            icon="flask"
            loading={faucet.isPending}
            onClick={() => faucet.mutate()}
          >
            Request {w.chain.faucet.amount} test tokens
          </Button>
        ) : null}
        {faucet.isSuccess ? (
          <p className="text-[12px] text-ink-muted">
            Mint sent: <TxHash hash={faucet.data.txHash} />
          </p>
        ) : null}
        {faucet.isError ? (
          <p className="text-[12px] text-danger-700">
            {faucet.error instanceof ApiError ? faucet.error.message : 'The faucet request failed.'}
          </p>
        ) : null}
      </div>
      <button
        type="button"
        onClick={() => {
          onDone()
          void w.disconnect()
        }}
        className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-[13px] text-ink hover:bg-surface-muted"
      >
        <Icon name="wallet" size={16} /> Disconnect wallet
      </button>
    </>
  )
}
