import { vi } from 'vitest'

export interface Route {
  method: string
  path: string
  status?: number
  body?: unknown
}

export interface RecordedCall {
  method: string
  url: string
  headers: Record<string, string>
  body: unknown
}

/**
 * Stubs global fetch with fixed responses keyed by method + path (query
 * ignored) and records every call. Unmatched requests fail the test loudly.
 */
export function stubApi(routes: Route[]) {
  const calls: RecordedCall[] = []
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const path = new URL(url, 'http://localhost').pathname.replace(/^\/api/, '')
    calls.push({
      method,
      url,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    })
    const route = routes.find((r) => r.method === method && r.path === path)
    if (!route) throw new Error(`Unexpected request ${method} ${path}`)
    return new Response(route.body === undefined ? '' : JSON.stringify(route.body), {
      status: route.status ?? 200,
      headers: { 'Content-Type': 'application/json' },
    })
  })
  vi.stubGlobal('fetch', fetchMock)
  return { calls, fetchMock }
}

/** Unsigned JWT-shaped token carrying only `exp` (the client reads nothing else). */
export function fakeToken(expSeconds: number) {
  const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: 'u1', exp: expSeconds })}.signature`
}
