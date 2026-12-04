import type { Eip1193Provider } from '../auth/ethereum'
import type { ReleaseTypedData } from '../api/types'

/**
 * ethers is loaded only when a transaction or a typed-data signature is
 * needed, so pages that only read stay small.
 */
export async function loadEthers() {
  return import('ethers')
}

export async function getSigner(provider: Eip1193Provider, expectedAccount: string) {
  const { BrowserProvider } = await loadEthers()
  const browser = new BrowserProvider(provider as never, 'any')
  const signer = await browser.getSigner(expectedAccount)
  return { browser, signer }
}

export async function contractFor(
  provider: Eip1193Provider,
  account: string,
  address: string,
  abi: readonly unknown[],
) {
  const { Contract } = await loadEthers()
  const { signer } = await getSigner(provider, account)
  return new Contract(address, abi as never, signer)
}

/** eth_signTypedData_v4 of a ReleaseApproval, as the EscrowManager verifies it. */
export async function signReleaseApproval(provider: Eip1193Provider, account: string, typed: ReleaseTypedData): Promise<string> {
  const { signer } = await getSigner(provider, account)
  return signer.signTypedData(typed.domain, typed.types, typed.message)
}

/** Human-readable reason for a failed wallet call or transaction. */
export async function describeTxError(error: unknown, abis: readonly (readonly unknown[])[] = []): Promise<string> {
  const e = error as { code?: string | number; shortMessage?: string; reason?: string; message?: string; data?: string; info?: { error?: { code?: number; message?: string } } }
  if (e?.code === 'ACTION_REJECTED' || e?.code === 4001 || e?.info?.error?.code === 4001) return 'The request was rejected in your wallet.'
  if (e?.data && typeof e.data === 'string' && e.data.length >= 10) {
    const { Interface } = await loadEthers()
    for (const abi of abis) {
      try {
        const parsed = new Interface(abi as never).parseError(e.data)
        if (parsed) return `The contract refused: ${parsed.name}${parsed.args.length ? `(${parsed.args.map(String).join(', ')})` : ''}`
      } catch {
        // try the next ABI
      }
    }
  }
  return e?.reason ?? e?.shortMessage ?? e?.info?.error?.message ?? e?.message ?? 'The transaction failed.'
}

/** Read-only contract call through the wallet's RPC (eth_call at latest). */
export async function readContract<T = unknown>(
  provider: Eip1193Provider,
  address: string,
  abi: readonly unknown[],
  fn: string,
  args: unknown[] = [],
): Promise<T> {
  const { Interface } = await loadEthers()
  const iface = new Interface(abi as never)
  const data = iface.encodeFunctionData(fn, args)
  const result = (await provider.request({ method: 'eth_call', params: [{ to: address, data }, 'latest'] })) as string
  const decoded = iface.decodeFunctionResult(fn, result)
  return (decoded.length === 1 ? decoded[0] : decoded) as T
}
