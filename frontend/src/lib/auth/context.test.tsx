import { renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it } from 'vitest'
import type { Profile } from '../api/types'
import { AuthContext, useCanManage, type AuthState } from './context'

function wrapper(user: Partial<Profile> | null) {
  const state = { status: user ? 'signed-in' : 'signed-out', user } as AuthState
  return ({ children }: { children: ReactNode }) => <AuthContext value={state}>{children}</AuthContext>
}

const project = { id: 'p1', name: 'Core', githubFullName: 'o/core' }

describe('useCanManage (display hint mirroring the backend)', () => {
  it('denies signed-out users', () => {
    const { result } = renderHook(() => useCanManage('p1'), { wrapper: wrapper(null) })
    expect(result.current).toBe(false)
  })

  it('allows maintainers and restricts owner-only actions to owners', () => {
    const user = { role: 'USER' as const, maintainerships: [{ role: 'MAINTAINER' as const, project }] }
    expect(renderHook(() => useCanManage('p1'), { wrapper: wrapper(user) }).result.current).toBe(true)
    expect(renderHook(() => useCanManage('p1', { ownerOnly: true }), { wrapper: wrapper(user) }).result.current).toBe(false)
    expect(renderHook(() => useCanManage('p2'), { wrapper: wrapper(user) }).result.current).toBe(false)
  })

  it('allows server-assigned admins', () => {
    const admin = { role: 'ADMIN' as const, maintainerships: [] }
    expect(renderHook(() => useCanManage('p1', { ownerOnly: true }), { wrapper: wrapper(admin) }).result.current).toBe(true)
  })
})
