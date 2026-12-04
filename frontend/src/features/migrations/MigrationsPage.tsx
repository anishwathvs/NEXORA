import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { QueryView } from '../../components/QueryView'
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Icon,
  LoadingRows,
  PageHeader,
  Pagination,
  Table,
  Tabs,
} from '../../components/ui'
import { commitmentsApi } from '../../lib/api/commitments'
import { migrationsApi } from '../../lib/api/migrations'
import { queryKeys } from '../../lib/api/queryKeys'
import type { CommitmentListItem } from '../../lib/api/types'
import { useAuth } from '../../lib/auth/context'
import { formatAmount, formatDateTime } from '../../lib/format'
import { useNow } from '../../lib/hooks'
import { useDocumentTitle } from '../../lib/hooks'
import { migrationColumns } from './columns'
import { SubmitMigrationDialog } from './SubmitMigrationDialog'

type Tab = 'tasks' | 'mine' | 'all'
const TAKE = 20

export function MigrationsPage() {
  useDocumentTitle('Migration workspace')
  const [tab, setTab] = useState<Tab>('tasks')
  return (
    <>
      <PageHeader
        title="Migration workspace"
        description="Triggered commitments that need a migration, and the pull requests submitted as evidence."
      />
      <Card>
        <div className="px-5 pt-2">
          <Tabs
            label="Migrations"
            value={tab}
            onChange={setTab}
            tabs={[
              { value: 'tasks', label: 'Active tasks' },
              { value: 'mine', label: 'My submissions' },
              { value: 'all', label: 'All submissions' },
            ]}
          />
        </div>
        {tab === 'tasks' ? <ActiveTasks /> : <Submissions mine={tab === 'mine'} />}
      </Card>
    </>
  )
}

function ActiveTasks() {
  const { user } = useAuth()
  const [submitting, setSubmitting] = useState<CommitmentListItem | null>(null)
  const q = { mine: true, status: 'TRIGGERED' as const, take: 100 }
  const list = useQuery({ queryKey: queryKeys.commitments.list(q), queryFn: () => commitmentsApi.list(q) })
  const mine = new Set(user?.maintainerships.map((m) => m.project.id))
  const now = useNow()

  return (
    <>
    <QueryView query={list} loading={<LoadingRows rows={3} />}>
      {(page) => {
        const tasks = page.items.filter((c) => mine.has(c.downstreamProjectId))
        return tasks.length === 0 ? (
          <EmptyState headingLevel={2} icon="migrations" title="No migration tasks" description="When a commitment funding one of your projects is triggered, its migration task appears here." />
        ) : (
          <ul className="divide-y divide-line">
            {tasks.map((c) => {
              const overdue = c.deadlineAt ? new Date(c.deadlineAt).getTime() < now : false
              return (
                <li key={c.id} className="flex flex-wrap items-center gap-4 px-5 py-4">
                  <div className="min-w-0 flex-1">
                    <Link to={`/commitments/${c.id}`} className="font-medium text-ink hover:text-primary-700">
                      {c.title}
                    </Link>
                    <p className="text-xs text-ink-muted">
                      Migrate {c.downstreamProject.name} after a change in {c.upstreamProject.name} · {formatAmount(c.amount, c.tokenSymbol)} on approval
                    </p>
                  </div>
                  <Badge tone={overdue ? 'danger' : 'warning'}>
                    <Icon name="clock" size={12} />
                    {overdue ? 'Deadline passed' : `Due ${formatDateTime(c.deadlineAt)}`}
                  </Badge>
                  <Button size="sm" icon="migrations" disabled={overdue} onClick={() => setSubmitting(c)}>
                    Submit PR
                  </Button>
                </li>
              )
            })}
          </ul>
        )
      }}
    </QueryView>
    {submitting ? <SubmitMigrationDialog commitment={submitting} open onClose={() => setSubmitting(null)} /> : null}
    </>
  )
}

function Submissions({ mine }: { mine: boolean }) {
  const navigate = useNavigate()
  const [skip, setSkip] = useState(0)
  const q = { mine: mine || undefined, skip, take: TAKE }
  const list = useQuery({ queryKey: queryKeys.migrations.list(q), queryFn: () => migrationsApi.list(q), placeholderData: keepPreviousData })
  return (
    <QueryView query={list}>
      {(page) =>
        page.items.length === 0 ? (
          <EmptyState headingLevel={2} icon="migrations" title={mine ? 'No submissions involving your projects' : 'No migrations submitted yet'} />
        ) : (
          <>
            <Table caption="Migration submissions" columns={migrationColumns} rows={page.items} rowKey={(m) => m.id} onRowClick={(m) => navigate(`/migrations/${m.id}`)} />
            <Pagination skip={page.skip} take={page.take} total={page.total} onChange={setSkip} />
          </>
        )
      }
    </QueryView>
  )
}

