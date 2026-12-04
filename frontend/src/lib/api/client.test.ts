import { afterEach, describe, expect, it, vi } from 'vitest'
import { stubApi } from '../../test/http'
import { ApiError, buildUrl, errorMessage, http, NetworkError, onUnauthorized, setAccessToken } from './client'

afterEach(() => {
  setAccessToken(null)
  onUnauthorized(null)
})

describe('ApiError', () => {
  it('collects NestJS message arrays and validation errors', () => {
    const e = new ApiError(400, { message: ['title too short'], errors: ['deadlineDays: required'] })
    expect(e.messages).toEqual(['title too short', 'deadlineDays: required'])
    expect(e.message).toBe('title too short')
  })

  it('falls back to a status-specific message', () => {
    expect(new ApiError(403, {}).message).toMatch(/not allowed/)
    expect(new ApiError(404, {}).message).toMatch(/not found/)
    expect(new ApiError(409, {}).message).toMatch(/conflicts/)
    expect(new ApiError(429, {}).message).toMatch(/Too many requests/)
  })

  it('exposes status helpers', () => {
    expect(new ApiError(401, {}).isUnauthorized).toBe(true)
    expect(new ApiError(403, {}).isForbidden).toBe(true)
    expect(new ApiError(404, {}).isNotFound).toBe(true)
    expect(new ApiError(409, {}).isConflict).toBe(true)
  })
})

describe('buildUrl', () => {
  it('drops empty query values', () => {
    expect(buildUrl('/projects', { search: '', status: 'ACTIVE', skip: 0, mine: undefined, x: null })).toBe(
      '/api/projects?status=ACTIVE&skip=0',
    )
  })
})

describe('request', () => {
  it('sends the bearer token and JSON body', async () => {
    const { calls } = stubApi([{ method: 'POST', path: '/projects', status: 201, body: { id: 'p1' } }])
    setAccessToken('token-1')
    await expect(http.post('/projects', { name: 'x' })).resolves.toEqual({ id: 'p1' })
    expect(calls[0].headers.Authorization).toBe('Bearer token-1')
    expect(calls[0].headers['Content-Type']).toBe('application/json')
    expect(calls[0].body).toEqual({ name: 'x' })
  })

  it('omits Authorization when signed out', async () => {
    const { calls } = stubApi([{ method: 'GET', path: '/health', body: {} }])
    await http.get('/health')
    expect(calls[0].headers.Authorization).toBeUndefined()
  })

  it('reports 401 on an authenticated request to the session handler', async () => {
    stubApi([{ method: 'GET', path: '/auth/me', status: 401, body: { message: 'Unauthorized' } }])
    const handler = vi.fn()
    onUnauthorized(handler)
    setAccessToken('expired')
    const error = await http.get('/auth/me').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(401)
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('does not treat 401 without a token as an expired session', async () => {
    stubApi([{ method: 'POST', path: '/auth/verify', status: 401, body: { message: 'Invalid signature' } }])
    const handler = vi.fn()
    onUnauthorized(handler)
    await expect(http.post('/auth/verify', {})).rejects.toThrow('Invalid signature')
    expect(handler).not.toHaveBeenCalled()
  })

  it('keeps the 409 body so callers can link the existing record', async () => {
    stubApi([{ method: 'POST', path: '/events', status: 409, body: { message: 'Duplicate', existingEventId: 'e1' } }])
    const error = (await http.post('/events', {}).catch((e: unknown) => e)) as ApiError
    expect(error.isConflict).toBe(true)
    expect(error.body.existingEventId).toBe('e1')
  })

  it('wraps unreachable servers in NetworkError', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    const error = await http.get('/projects').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(NetworkError)
    expect(errorMessage(error)).toMatch(/could not be reached/)
  })
})
