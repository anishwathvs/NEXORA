import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { QueryView } from '../../components/QueryView'
import { Button, Card, EmptyState, PageHeader, Pagination, Tabs } from '../../components/ui'
import { notificationsApi } from '../../lib/api/misc'
import { queryKeys } from '../../lib/api/queryKeys'
import type { Notification } from '../../lib/api/types'
import { cn } from '../../lib/cn'
import { formatRelative } from '../../lib/format'
import { useDocumentTitle } from '../../lib/hooks'

const ROUTES: Record<string, string> = {
  Commitment: '/commitments',
  Event: '/events',
  MigrationPR: '/migrations',
  Execution: '/executions',
  Project: '/projects',
}

export function NotificationsPage() {
  useDocumentTitle('Notifications')
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [skip, setSkip] = useState(0)
  const q = { unreadOnly: unreadOnly || undefined, skip, take: 25 }
  const list = useQuery({ queryKey: queryKeys.notifications.list(q), queryFn: () => notificationsApi.list(q), placeholderData: keepPreviousData })
  const invalidate = () => Promise.all([qc.invalidateQueries({ queryKey: queryKeys.notifications.all }), qc.invalidateQueries({ queryKey: queryKeys.overview })])
  const read = useMutation({ mutationFn: notificationsApi.read, onSuccess: invalidate })
  const readAll = useMutation({ mutationFn: notificationsApi.readAll, onSuccess: invalidate })

  const open = (n: Notification) => {
    if (!n.readAt) read.mutate(n.id)
    const base = n.entityType ? ROUTES[n.entityType] : undefined
    if (base && n.entityId) navigate(`${base}/${n.entityId}`)
  }

  return (
    <>
      <PageHeader
        title="Notifications"
        actions={
          <Button variant="secondary" icon="check" loading={readAll.isPending} onClick={() => readAll.mutate()}>
            Mark all as read
          </Button>
        }
      />
      <Card>
        <div className="px-5 pt-2">
          <Tabs
            label="Notification filter"
            value={unreadOnly ? 'unread' : 'all'}
            onChange={(v) => {
              setUnreadOnly(v === 'unread')
              setSkip(0)
            }}
            tabs={[
              { value: 'all', label: 'All' },
              { value: 'unread', label: 'Unread' },
            ]}
          />
        </div>
        <QueryView query={list}>
          {(page) =>
            page.items.length === 0 ? (
              <EmptyState icon="bell" title={unreadOnly ? 'No unread notifications' : 'No notifications yet'} />
            ) : (
              <>
                <ul className="divide-y divide-line">
                  {page.items.map((n) => (
                    <li key={n.id}>
                      <button type="button" onClick={() => open(n)} className="flex w-full gap-3 px-5 py-3.5 text-left hover:bg-surface-muted/70">
                        <span aria-hidden="true" className={cn('mt-1.5 size-2 shrink-0 rounded-full', n.readAt ? 'bg-transparent' : 'bg-primary-600')} />
                        <span className="min-w-0 flex-1">
                          <span className={cn('block text-[13px]', n.readAt ? 'text-ink-body' : 'font-semibold text-ink')}>{n.title}</span>
                          <span className="block text-xs text-ink-muted">{n.body}</span>
                        </span>
                        <span className="shrink-0 text-xs text-ink-subtle">{formatRelative(n.createdAt)}</span>
                        <span className="sr-only">{n.readAt ? 'Read' : 'Unread'}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                <Pagination skip={page.skip} take={page.take} total={page.total} onChange={setSkip} />
              </>
            )
          }
        </QueryView>
      </Card>
    </>
  )
}
