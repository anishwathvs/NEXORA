/**
 * Access-token persistence. The token lives in sessionStorage (per tab,
 * cleared when the tab closes) and is never used for anything but the
 * Authorization header. Roles are never read from it: the UI always uses the
 * role the API returns from /auth/me.
 */

const KEY = 'nexora.session'

export interface StoredSession {
  token: string
  walletAddress: string
  expiresAt: number
}

/** Reads `exp` from a JWT without trusting it for anything but expiry. */
export function tokenExpiry(token: string): number | null {
  const part = token.split('.')[1]
  if (!part) return null
  try {
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/'))
    const exp = (JSON.parse(json) as { exp?: unknown }).exp
    return typeof exp === 'number' ? exp * 1000 : null
  } catch {
    return null
  }
}

export function loadSession(now = Date.now()): StoredSession | null {
  try {
    const raw = sessionStorage.getItem(KEY)
    if (!raw) return null
    const session = JSON.parse(raw) as StoredSession
    if (typeof session.token !== 'string' || typeof session.expiresAt !== 'number' || session.expiresAt <= now) {
      sessionStorage.removeItem(KEY)
      return null
    }
    return session
  } catch {
    return null
  }
}

export function saveSession(session: StoredSession) {
  sessionStorage.setItem(KEY, JSON.stringify(session))
}

export function clearSession() {
  sessionStorage.removeItem(KEY)
}

/** Waits between attempts to confirm a stored session: about 70 s in all, longer than the API's one-minute rate-limit window. */
export const RESTORE_RETRY_DELAYS_MS = [1_000, 4_000, 10_000, 20_000, 35_000]
