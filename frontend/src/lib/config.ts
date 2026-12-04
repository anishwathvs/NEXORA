/** Runtime configuration derived from VITE_* environment variables. */
export const config = {
  apiBaseUrl: (import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/+$/, ''),
  chainId: Number(import.meta.env.VITE_CHAIN_ID || 80002),
} as const
