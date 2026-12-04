import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { MutationError } from '../../components/MutationError'
import { QueryView } from '../../components/QueryView'
import {
  Alert,
  Button,
  ButtonLink,
  Card,
  CommitmentStatusBadge,
  EmptyState,
  FundingStatusBadge,
  PageHeader,
  Pagination,
  Select,
  Table,
  type Column,
} from '../../components/ui'
import { commitmentsApi, type CommitmentQuery } from '../../lib/api/commitments'
import { queryKeys } from '../../lib/api/queryKeys'
import type { CommitmentListItem, CommitmentStatus, FundingStatus } from '../../lib/api/types'
import { useAuth } from '../../lib/auth/context'
import { formatAmount, formatDate } from '../../lib/format'
import { useDocumentTitle } from '../../lib/hooks'
import { presetFor, STATUS_GROUPS } from './triggers'

const TAKE = 20

export function CommitmentsPage() {
  useDocumentTitle('Commitment studio')
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { user } = useAuth()
  const [status, setStatus] = useState<CommitmentStatus | ''>('')
  const [funding, setFunding] = useState<FundingStatus | ''>('')
  const [mine, setMine] = useState(true)
  const [skip, setSkip] = useState(0)

  const query: CommitmentQuery = { status: status || undefined, fundingStatus: funding || undefined, mine: mine || undefined, skip, take: TAKE }
  const list = useQuery({ queryKey: queryKeys.commitments.list(query), queryFn: () => commitmentsApi.list(query), placeholderData: keepPreviousData })

  const expire = useMutation({
    mutationFn: () => commitmentsApi.expireOverdue(),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.commitments.all }),
  })

  const columns: Column<CommitmentListItem>[] = [
    {
      key: 'title',
      header: 'Commitment',
      cell: (c) => (
        <div className="max-w-80 min-w-0">
          <p className="truncate font-medium text-ink">{c.title}</p>
          <p className="truncate text-xs text-ink-muted">Sponsor: {c.sponsorProject.name}</p>
        </div>
      ),
    },
    {
      key: 'when',
      header: 'When',
      cell: (c) => (
        <div className="text-xs">
          <p className="font-medium text-ink">{presetFor(c.triggerEventType, c.minSeverity).label}</p>
          <p className="text-ink-muted">in {c.upstreamProject.name}</p>
        </div>
      ),
    },
    { key: 'then', header: 'Funds', cell: (c) => <span className="text-xs">{c.downstreamProject.name}</span> },
    { key: 'amount', header: 'Amount', align: 'right', cell: (c) => <span className="font-medium text-ink">{formatAmount(c.amount, c.tokenSymbol)}</span> },
    { key: 'status', header: 'Status', cell: (c) => <CommitmentStatusBadge value={c.status} /> },
    { key: 'funding', header: 'Funding', cell: (c) => <FundingStatusBadge value={c.fundingStatus} /> },
    {
      key: 'deadline',
      header: 'Deadline',
      cell: (c) => <span className="text-xs text-ink-muted">{c.deadlineAt ? formatDate(c.deadlineAt) : `${c.deadlineDays} days after trigger`}</span>,
    },
  ]

  return (
    <>
      <PageHeader
        title="Commitment studio"
        description="WHEN an upstream event happens, IF the conditions hold, THEN the downstream migration is funded through the agreed workflow."
        actions={
          <>
            {user?.role === 'ADMIN' ? (
              <Button variant="secondary" icon="clock" loading={expire.isPending} onClick={() => expire.mutate()}>
                Expire overdue
              </Button>
            ) : null}
            <ButtonLink to="/commitments/new" variant="primary" icon="plus">
              New commitment
            </ButtonLink>
          </>
        }
      />
      {expire.isSuccess ? (
        <Alert tone="success" className="mb-4">
          Overdue triggered commitments were expired.
        </Alert>
      ) : null}
      <MutationError error={expire.error} />
      <Card>
        <div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3.5">
          <Select aria-label="Status" className="w-52" value={status} onChange={(e) => { setStatus(e.target.value as CommitmentStatus | ''); setSkip(0) }}>
            <option value="">All statuses</option>
            {STATUS_GROUPS.map((g) => (
              <option key={g.value} value={g.value}>
                {g.label}
              </option>
            ))}
          </Select>
          <Select aria-label="Funding" className="w-48" value={funding} onChange={(e) => { setFunding(e.target.value as FundingStatus | ''); setSkip(0) }}>
            <option value="">Any funding</option>
            <option value="UNFUNDED">Not funded</option>
            <option value="PARTIALLY_FUNDED">Partially funded</option>
            <option value="FUNDED">Funded (confirmed)</option>
            <option value="RELEASED">Released</option>
            <option value="REFUNDED">Refunded</option>
          </Select>
          <label className="flex items-center gap-2 text-[13px]">
            <input type="checkbox" className="size-4 accent-primary-600" checked={mine} onChange={(e) => { setMine(e.target.checked); setSkip(0) }} />
            Involving my projects
          </label>
        </div>
        <QueryView query={list}>
          {(page) =>
            page.items.length === 0 ? (
              <EmptyState
                icon="commitments"
                title="No commitments match"
                description="Commitments start as drafts. Activate one to have the server evaluate it against incoming upstream events."
                action={<ButtonLink to="/commitments/new" variant="primary" icon="plus">New commitment</ButtonLink>}
              />
            ) : (
              <>
                <Table caption="Commitments" columns={columns} rows={page.items} rowKey={(c) => c.id} onRowClick={(c) => navigate(`/commitments/${c.id}`)} />
                <Pagination skip={page.skip} take={page.take} total={page.total} onChange={setSkip} />
              </>
            )
          }
        </QueryView>
      </Card>
    </>
  )
}
