import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NetworkBadge } from '../../components/chain/WalletControls'
import { fakeToken, stubApi } from '../../test/http'
import type { ChainConfig, Profile } from '../api/types'
import { AuthProvider } from '../auth/AuthProvider'
import type { Eip1193Provider } from '../auth/ethereum'
import { useWallet } from './context'
import { WalletProvider } from './WalletProvider'

const wallet = '0xabcdef0000000000000000000000000000000001'
const other = '0xabcdef0000000000000000000000000000000002'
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
const chain: ChainConfig = {
  enabled: true,
  chainId: 80002,
  chainName: 'Polygon Amoy',
  nativeCurrency: { name: 'POL', symbol: 'POL', decimals: 18 },
  publicRpcUrl: 'https://rpc-amoy.polygon.technology',
  explorerUrl: 'https://amoy.polygonscan.com',
  contracts: { CommitmentRegistry: '0x' + '1'.repeat(40), EscrowManager: '0x' + '2'.repeat(40) },
  testToken: { address: '0x' + '3'.repeat(40) },
  eip712: null,
  finality: 'finalized',
  faucet: { available: true, amount: '1000', cooldownSeconds: 3600 },
}

function installWallet(state: { chainId: number; accounts: string[] }) {
  const listeners = new Map<string, ((...a: unknown[]) => void)[]>()
  const emit = (event: string, ...args: unknown[]) => listeners.get(event)?.forEach((fn) => fn(...args))
  const request = vi.fn(async ({ method, params }: { method: string; params?: unknown[] }) => {
    if (method === 'eth_chainId') return `0x${state.chainId.toString(16)}`
    if (method === 'eth_accounts') return state.accounts
    if (method === 'eth_call') return '0x' + (1_500_000n).toString(16).padStart(64, '0')
    if (method === 'wallet_switchEthereumChain') {
      state.chainId = Number(BigInt((params![0] as { chainId: string }).chainId))
      emit('chainChanged', `0x${state.chainId.toString(16)}`)
      return null
    }
    if (method === 'wallet_revokePermissions') return null
    throw new Error(`unexpected ${method}`)
  })
  const provider: Eip1193Provider = {
    request,
    on: (event, fn) => listeners.set(event, [...(listeners.get(event) ?? []), fn]),
    removeListener: (event, fn) => listeners.set(event, (listeners.get(event) ?? []).filter((f) => f !== fn)),
  }
  window.ethereum = provider
  return { request, emit }
}

function Probe() {
  const w = useWallet()
  return (
    <div>
      <p data-testid="ready">{String(w.ready)}</p>
      <p data-testid="reason">{w.notReadyReason ?? ''}</p>
      <NetworkBadge />
      <button type="button" onClick={() => void w.disconnect()}>
        Disconnect
      </button>
    </div>
  )
}

function renderWallet(config: ChainConfig = chain) {
  sessionStorage.setItem('nexora.session', JSON.stringify({ token, walletAddress: wallet, expiresAt: Date.now() + 3_600_000 }))
  stubApi([
    { method: 'GET', path: '/auth/me', body: profile },
    { method: 'GET', path: '/chain/config', body: config },
  ])
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <WalletProvider>
          <Probe />
        </WalletProvider>
      </AuthProvider>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  delete window.ethereum
  sessionStorage.clear()
})

describe('WalletProvider', () => {
  it('detects the wrong network and switches to Polygon Amoy', async () => {
    const w = installWallet({ chainId: 1, accounts: [wallet] })
    renderWallet()
    expect(await screen.findByText('Wrong network · 1')).toBeInTheDocument()
    expect(screen.getByTestId('ready')).toHaveTextContent('false')
    expect(screen.getByTestId('reason')).toHaveTextContent('Switch your wallet to Polygon Amoy (chain 80002).')

    await userEvent.click(screen.getByRole('button', { name: 'Switch to Polygon Amoy' }))
    expect(await screen.findByText('Polygon Amoy · 80002')).toBeInTheDocument()
    expect(screen.getByTestId('ready')).toHaveTextContent('true')
    expect(w.request).toHaveBeenCalledWith({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x13882' }] })
  })

  it('is not ready when the wallet account is not the signed-in account', async () => {
    installWallet({ chainId: 80002, accounts: [other] })
    renderWallet()
    expect(await screen.findByText('Your wallet account is not the account you signed in with.')).toBeInTheDocument()
    expect(screen.getByTestId('ready')).toHaveTextContent('false')
  })

  it('reports when on-chain escrow is not configured', async () => {
    installWallet({ chainId: 80002, accounts: [wallet] })
    renderWallet({ ...chain, enabled: false, contracts: null })
    expect(await screen.findByText('On-chain escrow is not configured on this NEXORA server.')).toBeInTheDocument()
    const badge = screen.getByText('Off-chain only')
    expect(badge).toBeInTheDocument()
    // The configured network is named only as "not configured", never as connected.
    expect(badge).not.toHaveTextContent(/Amoy/)
    expect(badge).toHaveAttribute('title', expect.stringMatching(/Polygon Amoy · 80002\) is not configured/))
  })

  it('reports a missing wallet', async () => {
    renderWallet()
    expect(await screen.findByText('No Ethereum wallet was found. Install MetaMask to send transactions.')).toBeInTheDocument()
  })

  it('follows chain changes from the wallet and disconnects by revoking and signing out', async () => {
    const w = installWallet({ chainId: 80002, accounts: [wallet] })
    renderWallet()
    await screen.findByText('Polygon Amoy · 80002')
    await act(async () => w.emit('chainChanged', '0x89'))
    expect(await screen.findByText('Wrong network · 137')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
    expect(w.request).toHaveBeenCalledWith({ method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] })
    expect(sessionStorage.getItem('nexora.session')).toBeNull()
  })
})
