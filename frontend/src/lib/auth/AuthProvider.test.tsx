import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SignInPage } from '../../features/auth/SignInPage'
import { fakeToken, stubApi, type Route } from '../../test/http'
import type { Profile } from '../api/types'
import { AuthProvider } from './AuthProvider'
import { RESTORE_RETRY_DELAYS_MS } from './session'
import { useAuth } from './context'
import type { Eip1193Provider } from './ethereum'

const ADDRESS = '0xAbCdEf0000000000000000000000000000000001'
const wallet = ADDRESS.toLowerCase()
const token = fakeToken(Math.floor(Date.now() / 1000) + 3600)

const profile: Profile = {
  id: 'u1',
  walletAddress: wallet,
  displayName: 'Ada',
  githubUsername: null,
  role: 'USER',
  createdAt: '2026-12-01T00:00:00.000Z',
  email: null,
  lastLoginAt: null,
  updatedAt: '2026-12-01T00:00:00.000Z',
  maintainerships: [],
}

const signInRoutes: Route[] = [
  {
    method: 'POST',
    path: '/auth/nonce',
    body: { nonce: 'n-1', message: 'localhost wants you to sign in…\nNonce: n-1', expiresAt: '', domain: 'localhost', chainId: 80002 },
  },
  { method: 'POST', path: '/auth/verify', body: { accessToken: token, tokenType: 'Bearer', expiresAt: '', user: profile } },
  { method: 'GET', path: '/auth/me', body: profile },
]

type Listener = (...args: unknown[]) => void

function installWallet(overrides: Partial<Record<string, () => Promise<unknown>>> = {}) {
  const listeners = new Map<string, Listener>()
  const request = vi.fn(async ({ method }: { method: string; params?: unknown[] }) => {
    if (overrides[method]) return overrides[method]()
    if (method === 'eth_requestAccounts') return [ADDRESS]
    if (method === 'personal_sign') return '0xsignature'
    throw new Error(`unexpected ${method}`)
  })
  const provider: Eip1193Provider = {
    request,
    on: (event, fn) => listeners.set(event, fn),
    removeListener: (event) => listeners.delete(event),
  }
  window.ethereum = provider
  return { request, emit: (event: string, ...args: unknown[]) => listeners.get(event)?.(...args) }
}

function Status() {
  const { status, user, signOut } = useAuth()
  return (
    <div>
      <p data-testid="status">{status}</p>
      <p data-testid="role">{user?.role ?? ''}</p>
      <button type="button" onClick={signOut}>
        Sign out
      </button>
    </div>
  )
}

function renderAuth() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <Status />
        <SignInPage />
      </AuthProvider>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  delete window.ethereum
})

describe('wallet sign-in', () => {
  it('connects, signs the server message and verifies it', async () => {
    const { request } = installWallet()
    const { calls } = stubApi(signInRoutes)
    renderAuth()

    await userEvent.click(screen.getByRole('button', { name: /connect wallet/i }))
    expect(await screen.findByText('signed-in')).toBeInTheDocument()

    expect(calls.map((c) => `${c.method} ${new URL(c.url, 'http://x').pathname}`)).toEqual([
      'POST /api/auth/nonce',
      'POST /api/auth/verify',
      'GET /api/auth/me',
    ])
    expect(calls[0].body).toEqual({ walletAddress: wallet })
    // The client sends only what the server asked to be signed; it never sends a role.
    expect(calls[1].body).toEqual({ walletAddress: wallet, nonce: 'n-1', signature: '0xsignature' })
    expect(calls[2].headers.Authorization).toBe(`Bearer ${token}`)

    const signCall = request.mock.calls.find(([a]) => a.method === 'personal_sign')!
    const [hex, signer] = signCall[0].params as [string, string]
    expect(signer).toBe(wallet)
    expect(new TextDecoder().decode(Uint8Array.from(hex.slice(2).match(/../g)!.map((b) => parseInt(b, 16))))).toBe(
      'localhost wants you to sign in…\nNonce: n-1',
    )

    // Role displayed is the server's.
    expect(screen.getByTestId('role')).toHaveTextContent('USER')
    expect(JSON.parse(sessionStorage.getItem('nexora.session')!)).toMatchObject({ token, walletAddress: wallet })
  })

  it('shows a clear error when the signature is rejected', async () => {
    installWallet({ personal_sign: () => Promise.reject(Object.assign(new Error('denied'), { code: 4001 })) })
    const { calls } = stubApi(signInRoutes)
    renderAuth()

    await userEvent.click(screen.getByRole('button', { name: /connect wallet/i }))
    expect(await screen.findByText('The request was rejected in your wallet.')).toBeInTheDocument()
    expect(screen.getByTestId('status')).toHaveTextContent('signed-out')
    expect(calls.some((c) => c.url.includes('/auth/verify'))).toBe(false)
    expect(sessionStorage.getItem('nexora.session')).toBeNull()
  })

  it('surfaces server rejection of the signature', async () => {
    installWallet()
    stubApi([signInRoutes[0], { method: 'POST', path: '/auth/verify', status: 401, body: { message: 'Signature does not match wallet' } }])
    renderAuth()

    await userEvent.click(screen.getByRole('button', { name: /connect wallet/i }))
    expect(await screen.findByText('Signature does not match wallet')).toBeInTheDocument()
    expect(screen.getByTestId('status')).toHaveTextContent('signed-out')
  })

  it('disables sign-in without a wallet', () => {
    stubApi([])
    renderAuth()
    expect(screen.getByText('No wallet detected')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /connect wallet/i })).toBeDisabled()
  })
})

describe('session lifecycle', () => {
  async function signedIn() {
    const w = installWallet()
    const api = stubApi(signInRoutes)
    renderAuth()
    await userEvent.click(screen.getByRole('button', { name: /connect wallet/i }))
    await screen.findByText('signed-in')
    return { ...w, ...api }
  }

  it('signs out when the wallet account changes', async () => {
    const { emit } = await signedIn()
    act(() => emit('accountsChanged', ['0x0000000000000000000000000000000000000002']))
    expect(await screen.findByText(/Your wallet account changed/)).toBeInTheDocument()
    expect(screen.getByTestId('status')).toHaveTextContent('signed-out')
    expect(sessionStorage.getItem('nexora.session')).toBeNull()
  })

  it('sign-out clears the stored token', async () => {
    await signedIn()
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(screen.getByTestId('status')).toHaveTextContent('signed-out')
    expect(sessionStorage.getItem('nexora.session')).toBeNull()
  })

  it('restores a stored session only after the server confirms it', async () => {
    sessionStorage.setItem('nexora.session', JSON.stringify({ token, walletAddress: wallet, expiresAt: Date.now() + 60_000 }))
    stubApi([{ method: 'GET', path: '/auth/me', body: { ...profile, role: 'ADMIN' } }])
    renderAuth()
    expect(screen.getByTestId('status')).toHaveTextContent('restoring')
    expect(await screen.findByText('signed-in')).toBeInTheDocument()
    expect(screen.getByTestId('role')).toHaveTextContent('ADMIN')
  })

  it('keeps a stored session through a rate limit or outage and retries', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      sessionStorage.setItem('nexora.session', JSON.stringify({ token, walletAddress: wallet, expiresAt: Date.now() + 3_600_000 }))
      const answers = [
        { status: 429, body: { message: 'ThrottlerException: Too Many Requests' } },
        { status: 503, body: { message: 'Service Unavailable' } },
        { status: 200, body: profile },
      ]
      const fetchMock = vi.fn(async () => {
        const a = answers.shift()!
        return new Response(JSON.stringify(a.body), { status: a.status, headers: { 'Content-Type': 'application/json' } })
      })
      vi.stubGlobal('fetch', fetchMock)
      renderAuth()
      await act(() => vi.advanceTimersByTimeAsync(RESTORE_RETRY_DELAYS_MS[0] + RESTORE_RETRY_DELAYS_MS[1] + 100))
      expect(await screen.findByText('signed-in')).toBeInTheDocument()
      expect(fetchMock).toHaveBeenCalledTimes(3)
      expect(sessionStorage.getItem('nexora.session')).not.toBeNull()
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })

  it('asks to sign in again only after the server stays unreachable', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      sessionStorage.setItem('nexora.session', JSON.stringify({ token, walletAddress: wallet, expiresAt: Date.now() + 3_600_000 }))
      const fetchMock = vi.fn(async () => new Response('{}', { status: 503, headers: { 'Content-Type': 'application/json' } }))
      vi.stubGlobal('fetch', fetchMock)
      renderAuth()
      await act(() => vi.advanceTimersByTimeAsync(RESTORE_RETRY_DELAYS_MS.reduce((a, b) => a + b, 0) + 500))
      expect(await screen.findByText(/could not reach the server/)).toBeInTheDocument()
      expect(fetchMock).toHaveBeenCalledTimes(RESTORE_RETRY_DELAYS_MS.length + 1)
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })

  it('drops a stored session the server rejects', async () => {
    sessionStorage.setItem('nexora.session', JSON.stringify({ token, walletAddress: wallet, expiresAt: Date.now() + 60_000 }))
    stubApi([{ method: 'GET', path: '/auth/me', status: 401, body: { message: 'Unauthorized' } }])
    renderAuth()
    expect(await screen.findByText(/Your session expired/)).toBeInTheDocument()
    expect(sessionStorage.getItem('nexora.session')).toBeNull()
  })
})
