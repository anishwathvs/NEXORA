import { describe, expect, it } from 'vitest'
import { fakeToken } from '../../test/http'
import { clearSession, loadSession, saveSession, tokenExpiry } from './session'

describe('tokenExpiry', () => {
  it('reads exp in milliseconds', () => {
    expect(tokenExpiry(fakeToken(1_900_000_000))).toBe(1_900_000_000_000)
  })

  it('returns null for malformed tokens', () => {
    expect(tokenExpiry('not-a-jwt')).toBeNull()
    expect(tokenExpiry('a.%%%.c')).toBeNull()
  })
})

describe('stored session', () => {
  it('round-trips a valid session', () => {
    const session = { token: 't', walletAddress: '0xabc', expiresAt: 2_000 }
    saveSession(session)
    expect(loadSession(1_000)).toEqual(session)
    clearSession()
    expect(loadSession(1_000)).toBeNull()
  })

  it('discards an expired session', () => {
    saveSession({ token: 't', walletAddress: '0xabc', expiresAt: 1_000 })
    expect(loadSession(1_000)).toBeNull()
    expect(sessionStorage.getItem('nexora.session')).toBeNull()
  })

  it('discards malformed storage', () => {
    sessionStorage.setItem('nexora.session', JSON.stringify({ token: 1 }))
    expect(loadSession()).toBeNull()
  })
})
