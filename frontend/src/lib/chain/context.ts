import { createContext, useContext } from 'react'
import type { Eip1193Provider } from '../auth/ethereum'
import type { ChainConfig } from '../api/types'

export interface WalletState {
  /** An injected EIP-1193 wallet exists. */
  available: boolean
  provider: Eip1193Provider | null
  /** Backend chain configuration (null while loading or unreachable). */
  chain: ChainConfig | null
  /** On-chain features are configured on the backend. */
  enabled: boolean
  /** First account the wallet exposes to this site, lower case. */
  account: string | null
  /** Chain the wallet is currently on. */
  walletChainId: number | null
  onExpectedChain: boolean
  /** The wallet account is the signed-in user's wallet. */
  matchesUser: boolean
  /** Everything needed to send a transaction as the signed-in user. */
  ready: boolean
  /** Why `ready` is false, for display. */
  notReadyReason: string | null
  switching: boolean
  switchError: string | null
  switchNetwork(): Promise<void>
  connect(): Promise<void>
  /** Revokes this site's wallet permission (where supported) and signs out. */
  disconnect(): Promise<void>
}

export const WalletContext = createContext<WalletState | null>(null)

export function useWallet(): WalletState {
  const value = useContext(WalletContext)
  if (!value) throw new Error('useWallet must be used inside <WalletProvider>')
  return value
}
