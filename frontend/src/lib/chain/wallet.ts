import type { Eip1193Provider } from '../auth/ethereum'
import type { ChainConfig } from '../api/types'

/**
 * Wallet network and read helpers over raw EIP-1193 calls. Transactions and
 * typed-data signatures go through ethers (loaded on demand, see signer.ts).
 */

export const toHexChainId = (id: number) => `0x${id.toString(16)}`

export async function readChainId(provider: Eip1193Provider): Promise<number | null> {
  try {
    const hex = await provider.request({ method: 'eth_chainId' })
    return typeof hex === 'string' ? Number(BigInt(hex)) : null
  } catch {
    return null
  }
}

/** Accounts already authorised for this site, without prompting. */
export async function readAccounts(provider: Eip1193Provider): Promise<string[]> {
  try {
    const accounts = await provider.request({ method: 'eth_accounts' })
    return Array.isArray(accounts) ? accounts.filter((a): a is string => typeof a === 'string').map((a) => a.toLowerCase()) : []
  } catch {
    return []
  }
}

export class NetworkSwitchError extends Error {}

/**
 * Asks the wallet to switch to the configured chain, adding it first when the
 * wallet does not know it (EIP-3085) and a public RPC URL is configured.
 */
export async function switchToChain(provider: Eip1193Provider, chain: ChainConfig): Promise<void> {
  const chainId = toHexChainId(chain.chainId)
  try {
    await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] })
    return
  } catch (error) {
    const code = (error as { code?: number }).code
    if (code === 4001) throw new NetworkSwitchError('The network switch was rejected in your wallet.')
    if (code !== 4902) throw new NetworkSwitchError((error as Error).message || 'The wallet could not switch networks.')
  }
  if (!chain.publicRpcUrl)
    throw new NetworkSwitchError(`Your wallet does not know chain ${chain.chainId}. Add ${chain.chainName} to your wallet manually.`)
  try {
    await provider.request({
      method: 'wallet_addEthereumChain',
      params: [
        {
          chainId,
          chainName: chain.chainName,
          nativeCurrency: chain.nativeCurrency,
          rpcUrls: [chain.publicRpcUrl],
          ...(chain.explorerUrl ? { blockExplorerUrls: [chain.explorerUrl] } : {}),
        },
      ],
    })
  } catch (error) {
    const code = (error as { code?: number }).code
    throw new NetworkSwitchError(code === 4001 ? 'Adding the network was rejected in your wallet.' : (error as Error).message || 'The wallet could not add the network.')
  }
}

const pad32 = (hex: string) => hex.replace(/^0x/, '').toLowerCase().padStart(64, '0')

/** ERC-20 balanceOf through the wallet's RPC (no ethers needed). */
export async function readTokenBalance(provider: Eip1193Provider, token: string, owner: string): Promise<bigint> {
  const data = `0x70a08231${pad32(owner)}`
  const result = await provider.request({ method: 'eth_call', params: [{ to: token, data }, 'latest'] })
  return typeof result === 'string' && result !== '0x' ? BigInt(result) : 0n
}

/** Formats base units with `decimals`, trimming trailing zeros. */
export function formatUnits(value: bigint, decimals: number): string {
  const negative = value < 0n
  const abs = negative ? -value : value
  const base = 10n ** BigInt(decimals)
  const whole = abs / base
  const fraction = (abs % base).toString().padStart(decimals, '0').replace(/0+$/, '')
  return `${negative ? '-' : ''}${whole.toString()}${fraction ? `.${fraction}` : ''}`
}

/** Parses a human amount into base units; null when it does not fit `decimals`. */
export function parseUnits(value: string, decimals: number): bigint | null {
  const m = /^(\d{1,30})(?:\.(\d+))?$/.exec(value.trim())
  if (!m) return null
  const fraction = (m[2] ?? '').replace(/0+$/, '')
  if (fraction.length > decimals) return null
  return BigInt(m[1]) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, '0') || '0')
}

export function explorerTxUrl(chain: ChainConfig | undefined, hash: string): string | undefined {
  return chain?.explorerUrl ? `${chain.explorerUrl}/tx/${hash}` : undefined
}
