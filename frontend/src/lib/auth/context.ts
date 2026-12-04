import { createContext, useContext } from 'react'
import type { Profile } from '../api/types'

export type SignInStep = 'idle' | 'connecting' | 'requesting-nonce' | 'signing' | 'verifying'

export interface AuthState {
  status: 'restoring' | 'signed-out' | 'signed-in'
  user: Profile | null
  step: SignInStep
  error: string | null
  /** Informational message after a sign-out (expired session, account change). */
  notice: string | null
  signIn(): Promise<void>
  signOut(): void
  refreshUser(): Promise<Profile>
}

export const AuthContext = createContext<AuthState | null>(null)

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>')
  return ctx
}

/** Projects the signed-in user maintains, from the server's /auth/me answer. */
export function useMyProjects() {
  const { user } = useAuth()
  return user?.maintainerships ?? []
}

/**
 * Whether to offer management actions for a project. Purely a display hint:
 * the backend authorises every request independently.
 */
export function useCanManage(projectId: string | undefined, opts: { ownerOnly?: boolean } = {}) {
  const { user } = useAuth()
  if (!user || !projectId) return false
  // Mirrors ProjectAccessService.assertCanManage: platform admins may manage any project.
  if (user.role === 'ADMIN') return true
  const m = user.maintainerships.find((x) => x.project.id === projectId)
  return m ? !opts.ownerOnly || m.role === 'OWNER' : false
}
