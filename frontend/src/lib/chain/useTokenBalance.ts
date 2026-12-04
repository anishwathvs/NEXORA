import { useQuery } from '@tanstack/react-query'
import { queryKeys } from '../api/queryKeys'
import { useWallet } from './context'
import { formatUnits, readTokenBalance } from './wallet'

/** Test-token balance of the connected wallet, read through its own RPC. */
export function useTokenBalance() {
  const w = useWallet()
  const token = w.chain?.testToken?.address
  const decimals = useQuery({
    queryKey: [...queryKeys.chain.wallet, 'decimals', token],
    enabled: Boolean(w.provider && token && w.onExpectedChain),
    staleTime: Infinity,
    queryFn: async () => {
      const result = await w.provider!.request({ method: 'eth_call', params: [{ to: token, data: '0x313ce567' }, 'latest'] })
      return Number(BigInt(result as string))
    },
  })
  const balance = useQuery({
    queryKey: [...queryKeys.chain.wallet, 'balance', token, w.account],
    enabled: Boolean(w.provider && token && w.account && w.onExpectedChain),
    refetchInterval: 15_000,
    queryFn: () => readTokenBalance(w.provider!, token!, w.account!),
  })
  return {
    token,
    decimals: decimals.data,
    raw: balance.data,
    formatted: balance.data !== undefined && decimals.data !== undefined ? formatUnits(balance.data, decimals.data) : null,
    error: balance.error ?? decimals.error,
    refetch: () => void balance.refetch(),
  }
}
