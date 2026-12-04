/**
 * Minimal EIP-1193 wallet access (MetaMask or any injected provider).
 * Only two RPC calls are used: eth_requestAccounts and personal_sign.
 * Signing a message never creates a transaction and costs no gas.
 */

export interface Eip1193Provider {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>
  on?(event: string, listener: (...args: unknown[]) => void): void
  removeListener?(event: string, listener: (...args: unknown[]) => void): void
  isMetaMask?: boolean
}

declare global {
  interface Window {
    ethereum?: Eip1193Provider
  }
}

export class WalletError extends Error {
  readonly code: 'NO_PROVIDER' | 'REJECTED' | 'PENDING' | 'NO_ACCOUNT' | 'UNKNOWN'

  constructor(code: WalletError['code'], message: string) {
    super(message)
    this.name = 'WalletError'
    this.code = code
  }
}

export function getProvider(): Eip1193Provider | null {
  return typeof window !== 'undefined' && window.ethereum ? window.ethereum : null
}

function toWalletError(error: unknown): WalletError {
  const code = (error as { code?: number })?.code
  if (code === 4001) return new WalletError('REJECTED', 'The request was rejected in your wallet.')
  if (code === -32002)
    return new WalletError('PENDING', 'A wallet request is already open. Finish it in your wallet first.')
  const message = (error as { message?: string })?.message
  return new WalletError('UNKNOWN', message || 'The wallet request failed.')
}

/** Asks the wallet for access and returns the selected address in lower case. */
export async function requestAccount(provider: Eip1193Provider): Promise<string> {
  let accounts: unknown
  try {
    accounts = await provider.request({ method: 'eth_requestAccounts' })
  } catch (error) {
    throw toWalletError(error)
  }
  const first = Array.isArray(accounts) ? accounts[0] : undefined
  if (typeof first !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(first)) {
    throw new WalletError('NO_ACCOUNT', 'The wallet did not return an account.')
  }
  return first.toLowerCase()
}

/** EIP-191 personal_sign of a UTF-8 message, as the backend verifies it. */
export async function signMessage(provider: Eip1193Provider, address: string, message: string): Promise<string> {
  const hex = `0x${Array.from(new TextEncoder().encode(message), (b) => b.toString(16).padStart(2, '0')).join('')}`
  try {
    const signature = await provider.request({ method: 'personal_sign', params: [hex, address] })
    if (typeof signature !== 'string') throw new WalletError('UNKNOWN', 'The wallet returned no signature.')
    return signature
  } catch (error) {
    if (error instanceof WalletError) throw error
    throw toWalletError(error)
  }
}
