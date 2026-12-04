import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { chainApi } from '../api/chain'
import { queryKeys } from '../api/queryKeys'
import { useAuth } from '../auth/context'
import { getProvider, requestAccount } from '../auth/ethereum'
import { WalletContext, type WalletState } from './context'
import { NetworkSwitchError, readAccounts, readChainId, switchToChain } from './wallet'

/**
 * Tracks the injected wallet's account and network next to the backend's
 * chain configuration. Account changes are also handled by AuthProvider,
 * which signs the user out when the wallet account changes.
 */
export function WalletProvider({ children }: { children: ReactNode }) {
  const { user, signOut } = useAuth()
  const provider = getProvider()
  const [account, setAccount] = useState<string | null>(null)
  const [walletChainId, setWalletChainId] = useState<number | null>(null)
  const [switching, setSwitching] = useState(false)
  const [switchError, setSwitchError] = useState<string | null>(null)

  const chainQuery = useQuery({
    queryKey: queryKeys.chain.config,
    queryFn: chainApi.config,
    staleTime: 5 * 60_000,
    retry: 1,
  })
  const chain = chainQuery.data ?? null

  useEffect(() => {
    if (!provider) return
    let cancelled = false
    void Promise.all([readAccounts(provider), readChainId(provider)]).then(([accounts, id]) => {
      if (cancelled) return
      setAccount(accounts[0] ?? null)
      setWalletChainId(id)
    })
    const onAccounts = (...args: unknown[]) => {
      const list = args[0]
      setAccount(Array.isArray(list) && typeof list[0] === 'string' ? list[0].toLowerCase() : null)
    }
    const onChain = (...args: unknown[]) => {
      const hex = args[0]
      setWalletChainId(typeof hex === 'string' ? Number(BigInt(hex)) : null)
      setSwitchError(null)
    }
    provider.on?.('accountsChanged', onAccounts)
    provider.on?.('chainChanged', onChain)
    return () => {
      cancelled = true
      provider.removeListener?.('accountsChanged', onAccounts)
      provider.removeListener?.('chainChanged', onChain)
    }
  }, [provider])

  // Signing in requests the account; pick it up without waiting for an event.
  useEffect(() => {
    if (!provider || !user) return
    void readAccounts(provider).then((a) => setAccount(a[0] ?? null))
  }, [provider, user])

  const switchNetwork = useCallback(async () => {
    if (!provider || !chain) return
    setSwitching(true)
    setSwitchError(null)
    try {
      await switchToChain(provider, chain)
      setWalletChainId(await readChainId(provider))
    } catch (e) {
      setSwitchError(e instanceof NetworkSwitchError ? e.message : (e as Error).message)
    } finally {
      setSwitching(false)
    }
  }, [provider, chain])

  const connect = useCallback(async () => {
    if (!provider) return
    setAccount(await requestAccount(provider))
    setWalletChainId(await readChainId(provider))
  }, [provider])

  const disconnect = useCallback(async () => {
    if (provider) {
      try {
        // MetaMask supports revoking; other wallets may not: ignore.
        await provider.request({ method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] })
      } catch {
        // not supported
      }
    }
    setAccount(null)
    signOut()
  }, [provider, signOut])

  const value = useMemo<WalletState>(() => {
    const enabled = Boolean(chain?.enabled && chain.contracts)
    const onExpectedChain = chain !== null && walletChainId === chain.chainId
    const matchesUser = Boolean(user && account && account === user.walletAddress.toLowerCase())
    let notReadyReason: string | null = null
    if (!provider) notReadyReason = 'No Ethereum wallet was found. Install MetaMask to send transactions.'
    else if (!chain) notReadyReason = 'The chain configuration could not be loaded.'
    else if (!enabled) notReadyReason = 'On-chain escrow is not configured on this NEXORA server.'
    else if (!account) notReadyReason = 'Connect your wallet.'
    else if (!matchesUser) notReadyReason = 'Your wallet account is not the account you signed in with.'
    else if (!onExpectedChain) notReadyReason = `Switch your wallet to ${chain.chainName} (chain ${chain.chainId}).`
    return {
      available: provider !== null,
      provider,
      chain,
      enabled,
      account,
      walletChainId,
      onExpectedChain,
      matchesUser,
      ready: notReadyReason === null,
      notReadyReason,
      switching,
      switchError,
      switchNetwork,
      connect,
      disconnect,
    }
  }, [provider, chain, user, account, walletChainId, switching, switchError, switchNetwork, connect, disconnect])

  return <WalletContext value={value}>{children}</WalletContext>
}
