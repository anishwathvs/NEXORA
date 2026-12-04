import { Wallet, verifyTypedData } from 'ethers'
import { describe, expect, it, vi } from 'vitest'
import type { ChainConfig, ReleaseTypedData } from '../api/types'
import type { Eip1193Provider } from '../auth/ethereum'
import { describeTxError, signReleaseApproval } from './signer'
import { formatUnits, parseUnits, readTokenBalance, switchToChain } from './wallet'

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
  faucet: { available: false, amount: '1000', cooldownSeconds: 3600 },
}

const rpcError = (code: number) => Object.assign(new Error(`rpc ${code}`), { code })

describe('units', () => {
  it('parses and formats token amounts exactly', () => {
    expect(parseUnits('12.5', 6)).toBe(12_500_000n)
    expect(parseUnits('0.000001', 6)).toBe(1n)
    expect(parseUnits('1.0000000', 6)).toBe(1_000_000n)
    expect(parseUnits('0.0000001', 6)).toBeNull()
    expect(parseUnits('-1', 6)).toBeNull()
    expect(parseUnits('1e3', 6)).toBeNull()
    expect(formatUnits(12_500_000n, 6)).toBe('12.5')
    expect(formatUnits(1_000_000n, 6)).toBe('1')
    expect(formatUnits(1n, 18)).toBe('0.000000000000000001')
  })
})

describe('switchToChain', () => {
  it('switches with wallet_switchEthereumChain', async () => {
    const request = vi.fn().mockResolvedValue(null)
    await switchToChain({ request }, chain)
    expect(request).toHaveBeenCalledWith({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x13882' }] })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('adds Polygon Amoy when the wallet does not know it (4902)', async () => {
    const request = vi.fn().mockRejectedValueOnce(rpcError(4902)).mockResolvedValueOnce(null)
    await switchToChain({ request }, chain)
    expect(request).toHaveBeenLastCalledWith({
      method: 'wallet_addEthereumChain',
      params: [
        {
          chainId: '0x13882',
          chainName: 'Polygon Amoy',
          nativeCurrency: { name: 'POL', symbol: 'POL', decimals: 18 },
          rpcUrls: ['https://rpc-amoy.polygon.technology'],
          blockExplorerUrls: ['https://amoy.polygonscan.com'],
        },
      ],
    })
  })

  it('reports a rejected switch', async () => {
    const request = vi.fn().mockRejectedValue(rpcError(4001))
    await expect(switchToChain({ request }, chain)).rejects.toThrow('The network switch was rejected in your wallet.')
  })
})

describe('readTokenBalance', () => {
  it('encodes balanceOf and decodes the result', async () => {
    const request = vi.fn().mockResolvedValue('0x' + (5_000_000n).toString(16).padStart(64, '0'))
    const owner = '0xAbCdEf0000000000000000000000000000000001'
    await expect(readTokenBalance({ request }, chain.testToken!.address, owner)).resolves.toBe(5_000_000n)
    expect(request).toHaveBeenCalledWith({
      method: 'eth_call',
      params: [{ to: chain.testToken!.address, data: '0x70a08231' + owner.slice(2).toLowerCase().padStart(64, '0') }, 'latest'],
    })
  })
})

describe('EIP-712 release approval', () => {
  const typed: ReleaseTypedData = {
    domain: { name: 'NEXORA Escrow', version: '2', chainId: 31337, verifyingContract: '0x' + '2'.repeat(40) },
    types: {
      ReleaseApproval: [
        { name: 'commitmentId', type: 'uint256' },
        { name: 'milestoneIndex', type: 'uint256' },
        { name: 'migrationRef', type: 'bytes32' },
        { name: 'recipient', type: 'address' },
        { name: 'token', type: 'address' },
        { name: 'amount', type: 'uint256' },
        { name: 'deadline', type: 'uint256' },
      ],
    },
    primaryType: 'ReleaseApproval',
    message: {
      commitmentId: '7',
      milestoneIndex: '1',
      migrationRef: '0x' + 'ab'.repeat(16) + '00'.repeat(16),
      recipient: '0x' + '4'.repeat(40),
      token: '0x' + '3'.repeat(40),
      amount: '250000000',
      deadline: '1900000000',
    },
  }

  it('asks the wallet for eth_signTypedData_v4 and returns a signature that recovers to the approver', async () => {
    // Hardhat's public development key #1 (local test value only).
    const signer = new Wallet('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d')
    const account = signer.address.toLowerCase()
    const methods: string[] = []
    const provider: Eip1193Provider = {
      request: async ({ method, params }) => {
        methods.push(method)
        if (method === 'eth_chainId') return '0x7a69'
        if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [account]
        if (method === 'eth_signTypedData_v4') {
          const [from, json] = params as [string, string]
          expect(from.toLowerCase()).toBe(account)
          const payload = JSON.parse(json) as { domain: never; message: never; primaryType: string }
          expect(payload.primaryType).toBe('ReleaseApproval')
          return signer.signTypedData(payload.domain, typed.types, payload.message)
        }
        throw new Error(`unexpected ${method}`)
      },
    }
    const signature = await signReleaseApproval(provider, account, typed)
    expect(verifyTypedData(typed.domain, typed.types, typed.message, signature)).toBe(signer.address)
    expect(methods).toContain('eth_signTypedData_v4')
    expect(methods).not.toContain('eth_sendTransaction')
  })

  it('explains a rejected signature', async () => {
    await expect(describeTxError({ code: 'ACTION_REJECTED' })).resolves.toBe('The request was rejected in your wallet.')
  })
})
