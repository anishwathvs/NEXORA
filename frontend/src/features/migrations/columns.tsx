import { ReviewStatusBadge, type Column } from '../../components/ui'
import type { MigrationListItem } from '../../lib/api/types'
import { formatDate, formatRelative } from '../../lib/format'
import { submissionTerms } from '../commitments/milestonePlan'

const terms = (m: MigrationListItem) => submissionTerms(m.commitment.milestones, m.milestoneIndex, m.commitment)

export const migrationColumns: Column<MigrationListItem>[] = [
  {
    key: 'pr',
    header: 'Pull request',
    cell: (m) => (
      <div className="max-w-96 min-w-0">
        <p className="truncate font-medium text-ink">{m.title ?? `${m.repositoryFullName}#${m.prNumber}`}</p>
        <p className="truncate text-xs text-ink-muted">
          {m.repositoryFullName}#{m.prNumber}
          {m.githubAuthor ? ` · by ${m.githubAuthor}` : ''}
        </p>
      </div>
    ),
  },
  { key: 'commitment', header: 'Commitment', cell: (m) => (
      <span className="text-xs">
        {m.commitment.title}
        {terms(m).label ? <span className="block text-ink-muted">{terms(m).label}</span> : null}
      </span>
    ),
  },
  { key: 'approvals', header: 'Reviews', align: 'right', cell: (m) => `${m._count.approvals} / ${terms(m).requiredApprovals}` },
  { key: 'status', header: 'Review status', cell: (m) => <ReviewStatusBadge value={m.reviewStatus} /> },
  {
    key: 'deadline',
    header: 'Deadline',
    cell: (m) => <span className="text-xs text-ink-muted">{terms(m).deadlineAt ? formatDate(terms(m).deadlineAt!) : '—'}</span>,
  },
  { key: 'submitted', header: 'Submitted', cell: (m) => <span className="text-xs text-ink-muted">{formatRelative(m.createdAt)}</span> },
]
