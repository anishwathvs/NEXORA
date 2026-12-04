import { useCallback, useRef, useState } from 'react'
import { CommitmentRegistryAbi, EscrowManagerAbi, MockERC20Abi } from './abi.generated'
import { useWallet } from './context'
import { contractFor, describeTxError } from './signer'

export type TxPhase =
  | { phase: 'idle' }
  | { phase: 'wallet' }
  | { phase: 'pending'; hash: string }
  | { phase: 'mined'; hash: string; blockNumber: number }
  | { phase: 'failed'; hash?: string; error: string }

const ALL_ABIS = [CommitmentRegistryAbi, EscrowManagerAbi, MockERC20Abi] as const

export interface TxRequest {
  address: string
  abi: readonly unknown[]
  fn: string
  args: unknown[]
}

/**
 * Sends one contract call from the connected wallet and follows it to
 * inclusion. Inclusion is not confirmation: NEXORA records the result only
 * after its listener sees the event in a final block.
 */
export function useWalletTx(onMined?: (hash: string, blockNumber: number) => void) {
  const wallet = useWallet()
  const [state, setState] = useState<TxPhase>({ phase: 'idle' })
  const busy = useRef(false)

  const send = useCallback(
    async (req: TxRequest): Promise<{ hash: string; blockNumber: number } | null> => {
      if (busy.current) return null
      if (!wallet.ready || !wallet.provider || !wallet.account) {
        setState({ phase: 'failed', error: wallet.notReadyReason ?? 'The wallet is not ready.' })
        return null
      }
      busy.current = true
      let hash: string | undefined
      try {
        setState({ phase: 'wallet' })
        const contract = await contractFor(wallet.provider, wallet.account, req.address, req.abi)
        const fn = contract.getFunction(req.fn)
        // Simulate first so contract errors are explained before signing.
        await fn.staticCall(...req.args)
        const tx = await fn.send(...req.args)
        hash = tx.hash
        setState({ phase: 'pending', hash: tx.hash })
        const receipt = await tx.wait()
        if (!receipt || receipt.status !== 1) throw new Error('The transaction reverted.')
        setState({ phase: 'mined', hash: tx.hash, blockNumber: receipt.blockNumber })
        onMined?.(tx.hash, receipt.blockNumber)
        return { hash: tx.hash, blockNumber: receipt.blockNumber }
      } catch (error) {
        setState({ phase: 'failed', hash, error: await describeTxError(error, ALL_ABIS) })
        return null
      } finally {
        busy.current = false
      }
    },
    [wallet, onMined],
  )

  const reset = useCallback(() => setState({ phase: 'idle' }), [])
  const active = state.phase === 'wallet' || state.phase === 'pending'
  return { state, send, reset, active }
}
