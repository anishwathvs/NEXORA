import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { QueryView } from '../../components/QueryView'
import { Card, EmptyState, PageHeader, Pagination, Table, Tabs } from '../../components/ui'
import { migrationsApi } from '../../lib/api/migrations'
import { queryKeys } from '../../lib/api/queryKeys'
import { useDocumentTitle } from '../../lib/hooks'
import { migrationColumns } from './columns'

type Tab = 'reviewable' | 'pending' | 'history'
const TAKE = 20

export function ReviewsPage() {
  useDocumentTitle('Maintainer review')
  const navigate = useNavigate()
  const [tab, setTab] = useState<Tab>('reviewable')
  const [skip, setSkip] = useState(0)
  const q =
    tab === 'reviewable'
      ? { reviewable: true, skip, take: TAKE }
      : tab === 'pending'
        ? { reviewStatus: 'PENDING_REVIEW' as const, skip, take: TAKE }
        : { mine: true, skip, take: TAKE }
  const list = useQuery({ queryKey: queryKeys.migrations.list(q), queryFn: () => migrationsApi.list(q), placeholderData: keepPreviousData })

  return (
    <>
      <PageHeader
        title="Maintainer review"
        description="Upstream and sponsor maintainers approve migrations. Submitters and downstream maintainers cannot review their own work; the server enforces this on every review."
      />
      <Card>
        <div className="px-5 pt-2">
          <Tabs
            label="Review queues"
            value={tab}
            onChange={(t) => {
              setTab(t)
              setSkip(0)
            }}
            tabs={[
              { value: 'reviewable', label: 'Waiting for my review' },
              { value: 'pending', label: 'All pending' },
              { value: 'history', label: 'My projects’ history' },
            ]}
          />
        </div>
        <QueryView query={list}>
          {(page) =>
            page.items.length === 0 ? (
              <EmptyState headingLevel={2}
                icon="review"
                title={tab === 'reviewable' ? 'Nothing to review' : 'No submissions'}
                description={tab === 'reviewable' ? 'Migrations you are authorised to review appear here.' : undefined}
              />
            ) : (
              <>
                <Table caption="Migrations" columns={migrationColumns} rows={page.items} rowKey={(m) => m.id} onRowClick={(m) => navigate(`/migrations/${m.id}`)} />
                <Pagination skip={page.skip} take={page.take} total={page.total} onChange={setSkip} />
              </>
            )
          }
        </QueryView>
      </Card>
    </>
  )
}
