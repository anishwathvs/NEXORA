import { http } from './client'
import type { Profile } from './types'

export interface NonceResponse {
  nonce: string
  message: string
  expiresAt: string
  domain: string
  chainId: number
}

export interface VerifyResponse {
  accessToken: string
  tokenType: 'Bearer'
  expiresAt: string
  user: Profile
}

export const authApi = {
  nonce: (walletAddress: string) => http.post<NonceResponse>('/auth/nonce', { walletAddress }),
  verify: (walletAddress: string, nonce: string, signature: string) =>
    http.post<VerifyResponse>('/auth/verify', { walletAddress, nonce, signature }),
  me: () => http.get<Profile>('/auth/me'),
  updateProfile: (body: { displayName?: string | null; githubUsername?: string | null; email?: string | null }) =>
    http.patch<Profile>('/users/me', body),
}
