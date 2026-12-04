import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { projectsApi } from './api/projects'
import { queryKeys } from './api/queryKeys'

/** Active projects for pickers (first 100, alphabetical by the server's order). */
export function useProjectOptions() {
  const q = { status: 'ACTIVE' as const, take: 100 }
  return useQuery({ queryKey: queryKeys.projects.list(q), queryFn: () => projectsApi.list(q) })
}

export function useDebounced<T>(value: T, delay = 300): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(value), delay)
    return () => window.clearTimeout(t)
  }, [value, delay])
  return debounced
}

/** Current time, refreshed every minute; keeps render pure. */
export function useNow(intervalMs = 60_000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), intervalMs)
    return () => window.clearInterval(t)
  }, [intervalMs])
  return now
}

export function useDocumentTitle(title: string) {
  useEffect(() => {
    document.title = title ? `${title} · NEXORA` : 'NEXORA'
  }, [title])
}
