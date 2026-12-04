import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { QueryView } from '../../components/QueryView'
import {
  Button,
  Card,
  EmptyState,
  EventSourceBadge,
  EventStatusBadge,
  PageHeader,
  Pagination,
  Select,
  SeverityBadge,
  Table,
  type Column,
} from '../../components/ui'
import { eventsApi } from '../../lib/api/events'
import { queryKeys } from '../../lib/api/queryKeys'
import type { EventStatus, EventType, NexoraEvent } from '../../lib/api/types'
import { formatDateTime, humanize } from '../../lib/format'
import { useDocumentTitle, useProjectOptions } from '../../lib/hooks'
import { RegisterEventDialog } from './RegisterEventDialog'

const TYPES: EventType[] = ['RELEASE', 'BREAKING_CHANGE', 'SECURITY_ADVISORY', 'DEPRECATION', 'MAINTAINER_ABANDONMENT', 'MIGRATION_COMPLETED']
const TAKE = 20

export function EventsPage() {
  useDocumentTitle('Event monitor')
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const projects = useProjectOptions()
  const [projectId, setProjectId] = useState('')
  const [type, setType] = useState<EventType | ''>('')
  const [status, setStatus] = useState<EventStatus | ''>('')
  const [skip, setSkip] = useState(0)
  const q = { projectId: projectId || undefined, type: type || undefined, status: status || undefined, skip, take: TAKE }
  const list = useQuery({ queryKey: queryKeys.events.list(q), queryFn: () => eventsApi.list(q), placeholderData: keepPreviousData, refetchInterval: 30_000 })

  const registerOpen = params.get('register') === '1'
  const closeRegister = () => setParams({}, { replace: true })

  const columns: Column<NexoraEvent>[] = [
    {
      key: 'title',
      header: 'Event',
      cell: (e) => (
        <div className="max-w-96 min-w-0">
          <p className="truncate font-medium text-ink">{e.title}</p>
          <p className="truncate text-xs text-ink-muted">
            {humanize(e.type)}
            {e.version ? ` · ${e.previousVersion ? `${e.previousVersion} → ` : ''}${e.version}` : ''}
          </p>
        </div>
      ),
    },
    { key: 'project', header: 'Project', cell: (e) => e.project.name },
    { key: 'severity', header: 'Severity', cell: (e) => <SeverityBadge value={e.severity} /> },
    { key: 'source', header: 'Source', cell: (e) => <EventSourceBadge value={e.source} /> },
    { key: 'status', header: 'Processing', cell: (e) => <EventStatusBadge value={e.status} /> },
    { key: 'occurred', header: 'Occurred', cell: (e) => <span className="text-xs text-ink-muted">{formatDateTime(e.occurredAt)}</span> },
  ]

  return (
    <>
      <PageHeader
        title="Event monitor"
        description="Upstream releases, breaking changes, advisories and abandonment. Processing an event evaluates the active commitments on its project."
        actions={
          <Button icon="plus" onClick={() => setParams({ register: '1' })}>
            Register event
          </Button>
        }
      />
      <Card>
        <div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3.5">
          <Select aria-label="Project" className="w-56" value={projectId} onChange={(e) => { setProjectId(e.target.value); setSkip(0) }}>
            <option value="">All projects</option>
            {(projects.data?.items ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
          <Select aria-label="Type" className="w-52" value={type} onChange={(e) => { setType(e.target.value as EventType | ''); setSkip(0) }}>
            <option value="">All types</option>
            {TYPES.map((t) => (
              <option key={t} value={t}>
                {humanize(t)}
              </option>
            ))}
          </Select>
          <Select aria-label="Processing status" className="w-44" value={status} onChange={(e) => { setStatus(e.target.value as EventStatus | ''); setSkip(0) }}>
            <option value="">Any status</option>
            <option value="RECEIVED">Not processed</option>
            <option value="PROCESSING">Processing</option>
            <option value="PROCESSED">Processed</option>
            <option value="FAILED">Failed</option>
          </Select>
        </div>
        <QueryView query={list}>
          {(page) =>
            page.items.length === 0 ? (
              <EmptyState icon="events" title="No events" description="GitHub ingestion is not connected yet; maintainers can register events manually." />
            ) : (
              <>
                <Table caption="Events" columns={columns} rows={page.items} rowKey={(e) => e.id} onRowClick={(e) => navigate(`/events/${e.id}`)} />
                <Pagination skip={page.skip} take={page.take} total={page.total} onChange={setSkip} />
              </>
            )
          }
        </QueryView>
      </Card>
      {registerOpen ? <RegisterEventDialog open onClose={closeRegister} projectId={params.get('project') ?? undefined} /> : null}
    </>
  )
}
