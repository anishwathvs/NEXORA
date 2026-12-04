import { useCallback, useEffect, useState } from 'react'
import { apiGet, type HealthResponse } from './api'

export type BackendHealthState =
  | { kind: 'loading' }
  | { kind: 'online'; data: HealthResponse }
  | { kind: 'offline'; message: string }

/** Polls GET /health on the backend. */
export function useBackendHealth(intervalMs = 15000) {
  const [state, setState] = useState<BackendHealthState>({ kind: 'loading' })

  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const data = await apiGet<HealthResponse>('/health', { signal })
      setState({ kind: 'online', data })
    } catch (error) {
      if (signal?.aborted) return
      setState({ kind: 'offline', message: error instanceof Error ? error.message : 'Request failed' })
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    // State is only set after the request resolves (external system sync).
    // oxlint-disable-next-line react/set-state-in-effect
    void refresh(controller.signal)
    const id = window.setInterval(() => void refresh(controller.signal), intervalMs)
    return () => {
      controller.abort()
      window.clearInterval(id)
    }
  }, [refresh, intervalMs])

  return { state, refresh: () => refresh() }
}
