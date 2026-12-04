import { config } from '../config'

/** Error returned by the NEXORA API, with the parsed response body. */
export class ApiError extends Error {
  readonly status: number
  readonly messages: string[]
  readonly body: Record<string, unknown>

  constructor(status: number, body: Record<string, unknown>) {
    const raw = body.message
    const messages = Array.isArray(raw) ? raw.map(String) : raw ? [String(raw)] : []
    const errors = Array.isArray(body.errors) ? body.errors.map(String) : []
    const all = [...messages, ...errors]
    super(all[0] ?? defaultMessage(status))
    this.name = 'ApiError'
    this.status = status
    this.messages = all.length > 0 ? all : [defaultMessage(status)]
    this.body = body
  }

  get isUnauthorized() {
    return this.status === 401
  }
  get isForbidden() {
    return this.status === 403
  }
  get isNotFound() {
    return this.status === 404
  }
  get isConflict() {
    return this.status === 409
  }
}

/** The API could not be reached at all (server down, network error). */
export class NetworkError extends Error {
  constructor(cause: unknown) {
    super('The NEXORA API could not be reached. Check that the backend is running.')
    this.name = 'NetworkError'
    this.cause = cause
  }
}

function defaultMessage(status: number): string {
  switch (status) {
    case 400:
      return 'The request was invalid.'
    case 401:
      return 'Your session has expired. Sign in again.'
    case 403:
      return 'You are not allowed to perform this action.'
    case 404:
      return 'The requested record was not found.'
    case 409:
      return 'This conflicts with the current state of the record.'
    case 429:
      return 'Too many requests. Wait a minute and try again.'
    default:
      return status >= 500 ? 'The server failed to handle the request.' : `Request failed (${status}).`
  }
}

type Query = Record<string, string | number | boolean | undefined | null>

interface RequestOptions {
  query?: Query
  body?: unknown
  signal?: AbortSignal
}

let accessToken: string | null = null
let unauthorizedHandler: (() => void) | null = null

/** Set by the auth provider; the token is sent as a Bearer header. */
export function setAccessToken(token: string | null) {
  accessToken = token
}

/** Called when an authenticated request answers 401 (expired or revoked session). */
export function onUnauthorized(handler: (() => void) | null) {
  unauthorizedHandler = handler
}

export function buildUrl(path: string, query?: Query): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value))
  }
  const qs = params.toString()
  return `${config.apiBaseUrl}${path}${qs ? `?${qs}` : ''}`
}

export async function request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'
  const token = accessToken
  if (token) headers.Authorization = `Bearer ${token}`

  let response: Response
  try {
    response = await fetch(buildUrl(path, options.query), {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: options.signal,
    })
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error
    throw new NetworkError(error)
  }

  const text = await response.text()
  let data: unknown = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = { message: text }
    }
  }
  if (!response.ok) {
    if (response.status === 401 && token && token === accessToken) unauthorizedHandler?.()
    throw new ApiError(response.status, (data as Record<string, unknown>) ?? {})
  }
  return data as T
}

export const http = {
  get: <T>(path: string, query?: Query, signal?: AbortSignal) => request<T>('GET', path, { query, signal }),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, { body: body ?? {} }),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, { body }),
  delete: <T>(path: string) => request<T>('DELETE', path),
}

/** Human-readable message for any thrown value. */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError || error instanceof NetworkError) return error.message
  if (error instanceof Error) return error.message
  return 'Something went wrong.'
}
