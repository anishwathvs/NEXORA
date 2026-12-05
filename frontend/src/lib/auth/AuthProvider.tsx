import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { authApi } from '../api/auth'
import { ApiError, onUnauthorized, setAccessToken } from '../api/client'
import type { Profile } from '../api/types'
import { getProvider, requestAccount, signMessage } from './ethereum'
import { AuthContext, type AuthState, type SignInStep } from './context'
import { clearSession, loadSession, RESTORE_RETRY_DELAYS_MS, saveSession, tokenExpiry } from './session'

/**
 * Wallet sign-in against the backend contract:
 * connect wallet → POST /auth/nonce → personal_sign the server's message →
 * POST /auth/verify → keep the token for this tab → GET /auth/me for the user.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const [user, setUser] = useState<Profile | null>(null)
  const [status, setStatus] = useState<AuthState['status']>(() => (loadSession() ? 'restoring' : 'signed-out'))
  const [step, setStep] = useState<SignInStep>('idle')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const wallet = useRef<string | null>(null)
  const expiryTimer = useRef<number | undefined>(undefined)

  const endSession = useCallback(
    (message: string | null) => {
      window.clearTimeout(expiryTimer.current)
      clearSession()
      setAccessToken(null)
      wallet.current = null
      setUser(null)
      setStatus('signed-out')
      setStep('idle')
      setNotice(message)
      queryClient.clear()
    },
    [queryClient],
  )

  const startSession = useCallback(
    (token: string, walletAddress: string, expiresAt: number) => {
      setAccessToken(token)
      wallet.current = walletAddress
      window.clearTimeout(expiryTimer.current)
      // setTimeout caps at ~24.8 days; tokens are far shorter-lived.
      expiryTimer.current = window.setTimeout(
        () => endSession('Your session expired. Sign in again to continue.'),
        Math.max(0, expiresAt - Date.now()),
      )
    },
    [endSession],
  )

  // Restore a session from this tab and confirm it with the server.
  useEffect(() => {
    const stored = loadSession()
    if (!stored) return
    startSession(stored.token, stored.walletAddress, stored.expiresAt)
    let cancelled = false
    let attempt = 0
    let retryTimer: number | undefined
    // Only the server rejecting the token (401) ends the session. A rate limit
    // (429), a restart (503) or a network error is retried, so a busy or
    // briefly unavailable server does not sign anyone out.
    const confirm = () => {
      authApi
        .me()
        .then((profile) => {
          if (cancelled) return
          setUser(profile)
          setStatus('signed-in')
        })
        .catch((e: unknown) => {
          if (cancelled) return
          if (e instanceof ApiError && e.isUnauthorized) {
            endSession('Your session expired. Sign in again to continue.')
          } else if (attempt < RESTORE_RETRY_DELAYS_MS.length) {
            retryTimer = window.setTimeout(confirm, RESTORE_RETRY_DELAYS_MS[attempt++])
          } else {
            endSession('NEXORA could not reach the server to restore your session. Sign in again.')
          }
        })
    }
    confirm()
    return () => {
      cancelled = true
      window.clearTimeout(retryTimer)
    }
  }, [startSession, endSession])

  // Any 401 on an authenticated request ends the session.
  useEffect(() => {
    onUnauthorized(() => endSession('Your session expired. Sign in again to continue.'))
    return () => onUnauthorized(null)
  }, [endSession])

  // Switching or disconnecting the wallet account signs the user out.
  useEffect(() => {
    const provider = getProvider()
    if (!provider?.on) return
    const onAccounts = (...args: unknown[]) => {
      const accounts = args[0]
      const next = Array.isArray(accounts) && typeof accounts[0] === 'string' ? accounts[0].toLowerCase() : null
      if (wallet.current && next !== wallet.current) {
        endSession('Your wallet account changed. Sign in with the account you want to use.')
      }
    }
    provider.on('accountsChanged', onAccounts)
    return () => provider.removeListener?.('accountsChanged', onAccounts)
  }, [endSession])

  const signIn = useCallback(async () => {
    setError(null)
    setNotice(null)
    const provider = getProvider()
    if (!provider) {
      setError('No Ethereum wallet was found. Install MetaMask and reload this page.')
      return
    }
    try {
      setStep('connecting')
      const address = await requestAccount(provider)
      setStep('requesting-nonce')
      const challenge = await authApi.nonce(address)
      setStep('signing')
      const signature = await signMessage(provider, address, challenge.message)
      setStep('verifying')
      const result = await authApi.verify(address, challenge.nonce, signature)
      const expiresAt = tokenExpiry(result.accessToken) ?? Date.parse(result.expiresAt)
      saveSession({ token: result.accessToken, walletAddress: address, expiresAt })
      startSession(result.accessToken, address, expiresAt)
      const profile = await authApi.me()
      setUser(profile)
      setStatus('signed-in')
      setStep('idle')
    } catch (e) {
      setStep('idle')
      setAccessToken(null)
      clearSession()
      setError(e instanceof Error ? e.message : 'Sign-in failed.')
    }
  }, [startSession])

  const signOut = useCallback(() => endSession(null), [endSession])

  const refreshUser = useCallback(async () => {
    const profile = await authApi.me()
    setUser(profile)
    return profile
  }, [])

  const value = useMemo<AuthState>(
    () => ({ status, user, step, error, notice, signIn, signOut, refreshUser }),
    [status, user, step, error, notice, signIn, signOut, refreshUser],
  )
  return <AuthContext value={value}>{children}</AuthContext>
}
