import type { TxPhase } from './useWalletTx'

export type TxStep = 'Pending' | 'Submitted' | 'Confirmed' | 'Failed'

/**
 * The transaction's step in Pending → Submitted → Confirmed (or Failed).
 * A mined transaction is still Submitted: it is Confirmed only once NEXORA
 * has recorded it from a final block, which the caller tells us.
 */
export function txStep(state: TxPhase, confirmed = false): TxStep | null {
  if (state.phase === 'idle') return null
  if (state.phase === 'failed') return 'Failed'
  if (state.phase === 'wallet') return 'Pending'
  return state.phase === 'mined' && confirmed ? 'Confirmed' : 'Submitted'
}
