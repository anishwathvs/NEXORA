import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { WebhookCard } from './WebhookCard'
import { RepositoryCard } from './RepositoryCard'
import { OwnershipBadge, RepositoryStatusBadges } from './RepositoryEvidence'
import { MutationError } from '../../components/MutationError'
import { QueryView } from '../../components/QueryView'
import {
  Badge,
  Button,
  ButtonLink,
  Card,
  CardBody,
  CardHeader,
  CommitmentStatusBadge,
  DescriptionList,
  Dialog,
  EmptyState,
  EventStatusBadge,
  FundingStatusBadge,
  Icon,
  Input,
  LoadingRows,
  Mono,
  PageHeader,
  SeverityBadge,
  Tabs,
} from '../../components/ui'
import { commitmentsApi } from '../../lib/api/commitments'
import { dependenciesApi } from '../../lib/api/dependencies'
import { eventsApi } from '../../lib/api/events'
import { projectsApi, type UpdateProjectBody } from '../../lib/api/projects'
import { queryKeys } from '../../lib/api/queryKeys'
import type { Dependency, ProjectDetail } from '../../lib/api/types'
import { useAuth, useCanManage } from '../../lib/auth/context'
import { displayUser, formatAmount, formatDate, formatRelative, humanize } from '../../lib/format'
import { useDocumentTitle } from '../../lib/hooks'
import { AddDependencyDialog } from '../dependencies/AddDependencyDialog'
import { ProjectForm } from './ProjectForm'

export function ProjectDetailPage() {
  const { id = '' } = useParams()
  const project = useQuery({ queryKey: queryKeys.projects.detail(id), queryFn: () => projectsApi.get(id) })
  useDocumentTitle(project.data?.name ?? 'Project')
  return (
    <QueryView query={project}>
      {(p) => <ProjectView project={p} />}
    </QueryView>
  )
}

function ProjectView({ project }: { project: ProjectDetail }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const { refreshUser } = useAuth()
  const isMaintainer = useCanManage(project.id)
  const canManage = isMaintainer && project.status === 'ACTIVE'
  const isOwner = useCanManage(project.id, { ownerOnly: true })
  const [editing, setEditing] = useState(false)
  const [archiving, setArchiving] = useState(false)

  const invalidate = () =>
    Promise.all([qc.invalidateQueries({ queryKey: queryKeys.projects.all }), qc.invalidateQueries({ queryKey: queryKeys.overview })])

  const update = useMutation({
    mutationFn: (body: UpdateProjectBody) => projectsApi.update(project.id, body),
    onSuccess: async () => {
      await invalidate()
      setEditing(false)
    },
  })
  const archive = useMutation({
    mutationFn: () => projectsApi.archive(project.id),
    onSuccess: async () => {
      await Promise.all([invalidate(), refreshUser()])
      setArchiving(false)
      navigate('/projects')
    },
  })

  return (
    <>
      <PageHeader
        breadcrumbs={[{ label: 'Projects', to: '/projects' }, { label: project.name }]}
        title={
          <span className="flex flex-wrap items-center gap-3">
            {project.name}
            <Badge tone={project.status === 'ACTIVE' ? 'success' : 'neutral'} dot>
              {project.status === 'ACTIVE' ? 'Active' : 'Archived'}
            </Badge>
          </span>
        }
        description={project.description ?? undefined}
        actions={
          <>
            <ButtonLink to={`/risk?project=${project.id}`} icon="risk" variant="secondary">
              Risk
            </ButtonLink>
            <ButtonLink to={`/graph?root=${project.id}`} icon="graph" variant="secondary">
              Graph
            </ButtonLink>
            {canManage ? (
              <Button icon="edit" variant="secondary" onClick={() => setEditing(true)}>
                Edit
              </Button>
            ) : null}
            {isOwner && project.status === 'ACTIVE' ? (
              <Button icon="archive" variant="danger" onClick={() => setArchiving(true)}>
                Archive
              </Button>
            ) : null}
          </>
        }
      />

      <div className="grid gap-6 xl:grid-cols-3">
        <div className="space-y-6 xl:col-span-2">
          <Card>
            <CardHeader title="Details" />
            <CardBody>
              <DescriptionList
                items={[
                  {
                    label: 'Repository',
                    value: (
                      <a href={project.repositoryUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-primary-700 underline underline-offset-2 hover:decoration-2">
                        {project.githubFullName}
                        <Icon name="external" size={13} />
                      </a>
                    ),
                  },
                  { label: 'GitHub check', value: <RepositoryStatusBadges project={project} /> },
                  { label: 'Repository control', value: <OwnershipBadge project={project} /> },
                  { label: 'Ecosystem', value: project.ecosystem },
                  { label: 'Package', value: project.packageName ? <Mono>{project.packageName}</Mono> : '—' },
                  {
                    label: 'Homepage',
                    value: project.homepageUrl ? (
                      <a href={project.homepageUrl} target="_blank" rel="noreferrer noopener" className="text-primary-700 underline underline-offset-2 hover:decoration-2">
                        {project.homepageUrl}
                      </a>
                    ) : (
                      '—'
                    ),
                  },
                  { label: 'Payout address', value: project.payoutAddress ? <Mono>{project.payoutAddress}</Mono> : 'Not set' },
                  { label: 'Owner', value: displayUser(project.owner) },
                  { label: 'Registered', value: formatDate(project.createdAt) },
                  {
                    label: 'Activity',
                    value: `${project._count.events} event(s) · ${project._count.sponsoredCommitments} sponsored · ${project._count.incomingCommitments} incoming commitment(s)`,
                  },
                ]}
              />
            </CardBody>
          </Card>
          <DependenciesCard project={project} canManage={canManage} />
          <ProjectCommitmentsCard projectId={project.id} />
        </div>
        <div className="space-y-6">
          <MaintainersCard project={project} isOwner={isOwner && project.status === 'ACTIVE'} />
          <ProjectEventsCard projectId={project.id} canManage={canManage} />
          {isMaintainer ? <RepositoryCard project={project} /> : null}
          {isMaintainer ? <WebhookCard projectId={project.id} repository={project.githubFullName} /> : null}
        </div>
      </div>

      <Dialog open={editing} onClose={() => setEditing(false)} title="Edit project">
        <ProjectForm project={project} submitting={update.isPending} error={update.error} onSubmit={(b) => update.mutate(b as UpdateProjectBody)} onCancel={() => setEditing(false)} />
      </Dialog>
      <ConfirmDialog
        open={archiving}
        title="Archive project?"
        confirmLabel="Archive project"
        danger
        pending={archive.isPending}
        error={archive.error}
        onConfirm={() => archive.mutate()}
        onClose={() => {
          setArchiving(false)
          archive.reset()
        }}
      >
        <p>
          <strong>{project.name}</strong> will be hidden from new dependencies and commitments. The server refuses to archive a project while its commitments are in progress.
        </p>
      </ConfirmDialog>
    </>
  )
}

function DependenciesCard({ project, canManage }: { project: ProjectDetail; canManage: boolean }) {
  const qc = useQueryClient()
  const [tab, setTab] = useState<'upstream' | 'downstream'>('upstream')
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<Dependency | null>(null)
  const q = { projectId: project.id, direction: tab, take: 100 }
  const deps = useQuery({ queryKey: queryKeys.dependencies.list(q), queryFn: () => dependenciesApi.list(q) })
  const remove = useMutation({
    mutationFn: (id: string) => dependenciesApi.remove(id),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: queryKeys.dependencies.all }),
        qc.invalidateQueries({ queryKey: queryKeys.projects.all }),
        qc.invalidateQueries({ queryKey: queryKeys.overview }),
      ])
      setRemoving(null)
    },
  })

  return (
    <Card>
      <CardHeader
        title="Dependencies"
        description="Upstream projects this one depends on, and downstream projects that depend on it."
        actions={
          canManage ? (
            <Button size="sm" icon="plus" variant="secondary" onClick={() => setAdding(true)}>
              Add dependency
            </Button>
          ) : null
        }
      />
      <div className="px-5">
        <Tabs
          label="Dependency direction"
          value={tab}
          onChange={setTab}
          tabs={[
            { value: 'upstream', label: 'Depends on' },
            { value: 'downstream', label: 'Dependents' },
          ]}
        />
      </div>
      <QueryView query={deps} loading={<LoadingRows rows={2} />}>
        {(page) =>
          page.items.length === 0 ? (
            <EmptyState icon="graph" title={tab === 'upstream' ? 'No upstream dependencies declared' : 'No projects depend on this one yet'} />
          ) : (
            <ul className="divide-y divide-line">
              {page.items.map((d) => {
                const other = tab === 'upstream' ? d.upstreamProject : d.downstreamProject
                return (
                  <li key={d.id} className="flex items-center gap-3 px-5 py-3">
                    <Link to={`/projects/${other.id}`} className="min-w-0 flex-1 hover:text-primary-700">
                      <span className="block truncate text-[13px] font-medium text-ink">{other.name}</span>
                      <span className="block truncate text-xs text-ink-muted">{other.githubFullName}</span>
                    </Link>
                    <Badge tone="outline">{humanize(d.dependencyType)}</Badge>
                    {d.versionRange ? <Mono>{d.versionRange}</Mono> : null}
                    {tab === 'upstream' && canManage ? (
                      <button type="button" className="rounded-md p-1.5 text-ink-muted hover:bg-danger-50 hover:text-danger-700" aria-label={`Remove dependency on ${other.name}`} onClick={() => setRemoving(d)}>
                        <Icon name="trash" size={16} />
                      </button>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          )
        }
      </QueryView>
      <AddDependencyDialog open={adding} onClose={() => setAdding(false)} downstreamProjectId={project.id} />
      <ConfirmDialog
        open={Boolean(removing)}
        title="Remove dependency?"
        confirmLabel="Remove"
        danger
        pending={remove.isPending}
        error={remove.error}
        onConfirm={() => removing && remove.mutate(removing.id)}
        onClose={() => {
          setRemoving(null)
          remove.reset()
        }}
      >
        <p>
          {project.name} will no longer be recorded as depending on <strong>{removing?.upstreamProject.name}</strong>. Dependencies referenced by commitments cannot be removed.
        </p>
      </ConfirmDialog>
    </Card>
  )
}

function MaintainersCard({ project, isOwner }: { project: ProjectDetail; isOwner: boolean }) {
  const qc = useQueryClient()
  const { user } = useAuth()
  const [wallet, setWallet] = useState('')
  const [localError, setLocalError] = useState<string | null>(null)
  const refresh = () => qc.invalidateQueries({ queryKey: queryKeys.projects.detail(project.id) })
  const add = useMutation({
    mutationFn: (address: string) => projectsApi.addMaintainer(project.id, address),
    onSuccess: async () => {
      setWallet('')
      await refresh()
    },
  })
  const remove = useMutation({ mutationFn: (userId: string) => projectsApi.removeMaintainer(project.id, userId), onSuccess: refresh })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const address = wallet.trim().toLowerCase()
    if (!/^0x[0-9a-f]{40}$/.test(address)) return setLocalError('Enter a 0x-prefixed 40-character wallet address.')
    setLocalError(null)
    add.mutate(address)
  }

  return (
    <Card>
      <CardHeader title="Maintainers" description={isOwner ? 'As owner you can add and remove maintainers.' : undefined} />
      <ul className="divide-y divide-line">
        {project.maintainers.map((m) => (
          <li key={m.id} className="flex items-center gap-3 px-5 py-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-medium text-ink">
                {displayUser(m.user)}
                {m.userId === user?.id ? <span className="ml-1.5 text-xs font-normal text-ink-muted">(you)</span> : null}
              </p>
              <p className="truncate font-mono text-[11.5px] text-ink-muted">{m.user.walletAddress}</p>
            </div>
            <Badge tone={m.role === 'OWNER' ? 'navy' : 'outline'}>{m.role === 'OWNER' ? 'Owner' : 'Maintainer'}</Badge>
            {isOwner && m.role !== 'OWNER' ? (
              <button
                type="button"
                className="rounded-md p-1.5 text-ink-muted hover:bg-danger-50 hover:text-danger-700 disabled:opacity-40"
                aria-label={`Remove ${displayUser(m.user)}`}
                disabled={remove.isPending}
                onClick={() => remove.mutate(m.userId)}
              >
                <Icon name="trash" size={16} />
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {isOwner ? (
        <form onSubmit={submit} className="space-y-2 border-t border-line px-5 py-4" noValidate>
          <label htmlFor="add-maintainer" className="block text-[13px] font-medium text-ink">
            Add maintainer by wallet
          </label>
          <div className="flex gap-2">
            <Input id="add-maintainer" className="font-mono" placeholder="0x…" value={wallet} onChange={(e) => setWallet(e.target.value)} />
            <Button type="submit" variant="secondary" loading={add.isPending}>
              Add
            </Button>
          </div>
          <p className="text-xs text-ink-muted">The person must have signed in to NEXORA once.</p>
          {localError ? <p className="text-xs text-danger-700">{localError}</p> : null}
          <MutationError error={add.error ?? remove.error} />
        </form>
      ) : null}
    </Card>
  )
}

function ProjectCommitmentsCard({ projectId }: { projectId: string }) {
  const q = { projectId, take: 10 }
  const list = useQuery({ queryKey: queryKeys.commitments.list(q), queryFn: () => commitmentsApi.list(q) })
  return (
    <Card>
      <CardHeader title="Commitments" description="Sponsored by, triggered by, or funding this project" />
      <QueryView query={list} loading={<LoadingRows rows={2} />}>
        {(page) =>
          page.items.length === 0 ? (
            <EmptyState icon="commitments" title="No commitments involve this project" />
          ) : (
            <ul className="divide-y divide-line">
              {page.items.map((c) => (
                <li key={c.id}>
                  <Link to={`/commitments/${c.id}`} className="flex items-center gap-3 px-5 py-3 hover:bg-surface-muted/70">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-ink">{c.title}</span>
                      <span className="block truncate text-xs text-ink-muted">
                        WHEN {humanize(c.triggerEventType).toLowerCase()} in {c.upstreamProject.name} → fund {c.downstreamProject.name} · {formatAmount(c.amount, c.tokenSymbol)}
                      </span>
                    </span>
                    <CommitmentStatusBadge value={c.status} />
                    <FundingStatusBadge value={c.fundingStatus} />
                  </Link>
                </li>
              ))}
            </ul>
          )
        }
      </QueryView>
    </Card>
  )
}

function ProjectEventsCard({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  const q = { projectId, take: 6 }
  const list = useQuery({ queryKey: queryKeys.events.list(q), queryFn: () => eventsApi.list(q) })
  return (
    <Card>
      <CardHeader
        title="Events"
        actions={
          canManage ? (
            <ButtonLink to={`/events?register=1&project=${projectId}`} size="sm" variant="secondary" icon="plus">
              Register
            </ButtonLink>
          ) : null
        }
      />
      <QueryView query={list} loading={<LoadingRows rows={2} />}>
        {(page) =>
          page.items.length === 0 ? (
            <EmptyState icon="events" title="No events for this project" />
          ) : (
            <ul className="divide-y divide-line">
              {page.items.map((e) => (
                <li key={e.id}>
                  <Link to={`/events/${e.id}`} className="block px-5 py-3 hover:bg-surface-muted/70">
                    <span className="block truncate text-[13px] font-medium text-ink">{e.title}</span>
                    <span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
                      {humanize(e.type)} · {formatRelative(e.occurredAt)}
                      <SeverityBadge value={e.severity} />
                      <EventStatusBadge value={e.status} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )
        }
      </QueryView>
    </Card>
  )
}
