import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { TxHash } from '../../components/chain/TxStatus'
import { QueryView } from '../../components/QueryView'
import {
  Card,
  CommitmentStatusBadge,
  EmptyState,
  ExecutionStatusBadge,
  PageHeader,
  Pagination,
  Select,
  Table,
  executionStatusMeta,
  type Column,
} from '../../components/ui'
import { executionsApi } from '../../lib/api/misc'
import { queryKeys } from '../../lib/api/queryKeys'
import type { ExecutionListItem, ExecutionStatus } from '../../lib/api/types'
import { formatAmount, formatDateTime } from '../../lib/format'
import { useDocumentTitle, useProjectOptions } from '../../lib/hooks'

const TAKE = 20

export function ExecutionsPage() {
  useDocumentTitle('Execution explorer')
  const navigate = useNavigate()
  const projects = useProjectOptions()
  const [status, setStatus] = useState<ExecutionStatus | ''>('')
  const [projectId, setProjectId] = useState('')
  const [skip, setSkip] = useState(0)
  const q = { status: status || undefined, projectId: projectId || undefined, skip, take: TAKE }
  const list = useQuery({ queryKey: queryKeys.executions.list(q), queryFn: () => executionsApi.list(q), placeholderData: keepPreviousData })

  const columns: Column<ExecutionListItem>[] = [
    {
      key: 'commitment',
      header: 'Commitment',
      cell: (x) => (
        <div className="max-w-80 min-w-0">
          <p className="truncate font-medium text-ink">{x.commitment.title}</p>
          {x.commitment.milestones.length > 1 ? (
            <p className="truncate text-xs text-ink-muted">
              Milestone {x.milestoneIndex + 1}: {x.commitment.milestones.find((m) => m.index === x.milestoneIndex)?.title ?? '—'}
            </p>
          ) : null}
          <div className="mt-0.5">
            <CommitmentStatusBadge value={x.commitment.status} />
          </div>
        </div>
      ),
    },
    { key: 'amount', header: 'Amount', align: 'right', cell: (x) => <span className="font-medium text-ink">{formatAmount(x.amount, x.tokenSymbol)}</span> },
    { key: 'status', header: 'Settlement', cell: (x) => <ExecutionStatusBadge value={x.status} /> },
    {
      key: 'tx',
      header: 'Transaction',
      cell: (x) => (x.txHash ? <TxHash hash={x.txHash} /> : <span className="text-xs text-ink-subtle">Not submitted</span>),
    },
    { key: 'created', header: 'Created', cell: (x) => <span className="text-xs text-ink-muted">{formatDateTime(x.createdAt)}</span> },
  ]

  return (
    <>
      <PageHeader
        title="Execution explorer"
        description="Settlements created when a migration reaches its required approvals. Only records stored by the server are listed; simulations never appear here."
      />
      <Card className="mb-6 px-5 py-4">
        <ul className="grid gap-3 text-xs sm:grid-cols-2 xl:grid-cols-4">
          {(Object.keys(executionStatusMeta) as ExecutionStatus[]).map((s) => (
            <li key={s} className="flex items-start gap-2">
              <ExecutionStatusBadge value={s} />
              <span className="text-ink-muted">{executionStatusMeta[s].hint ?? (s === 'CONFIRMED' ? 'Settlement confirmed on-chain' : 'Settlement failed; can be retried')}</span>
            </li>
          ))}
        </ul>
      </Card>
      <Card>
        <div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3.5">
          <Select aria-label="Status" className="w-56" value={status} onChange={(e) => { setStatus(e.target.value as ExecutionStatus | ''); setSkip(0) }}>
            <option value="">All statuses</option>
            {(Object.keys(executionStatusMeta) as ExecutionStatus[]).map((s) => (
              <option key={s} value={s}>
                {executionStatusMeta[s].label}
              </option>
            ))}
          </Select>
          <Select aria-label="Project" className="w-56" value={projectId} onChange={(e) => { setProjectId(e.target.value); setSkip(0) }}>
            <option value="">All projects</option>
            {(projects.data?.items ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </div>
        <QueryView query={list}>
          {(page) =>
            page.items.length === 0 ? (
              <EmptyState icon="executions" title="No executions" description="An execution appears once a migration is approved by the required number of reviewers." />
            ) : (
              <>
                <Table caption="Executions" columns={columns} rows={page.items} rowKey={(x) => x.id} onRowClick={(x) => navigate(`/executions/${x.id}`)} />
                <Pagination skip={page.skip} take={page.take} total={page.total} onChange={setSkip} />
              </>
            )
          }
        </QueryView>
      </Card>
    </>
  )
}
