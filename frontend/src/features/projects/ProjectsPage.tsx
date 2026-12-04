import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { QueryView } from '../../components/QueryView'
import { Badge, Button, Card, Dialog, EmptyState, Input, PageHeader, Pagination, Select, Table, type Column } from '../../components/ui'
import { projectsApi, type ProjectQuery, type RegisterProjectBody } from '../../lib/api/projects'
import { queryKeys } from '../../lib/api/queryKeys'
import type { Ecosystem, ProjectListItem } from '../../lib/api/types'
import { useAuth } from '../../lib/auth/context'
import { formatDate } from '../../lib/format'
import { useDebounced, useDocumentTitle } from '../../lib/hooks'
import { ECOSYSTEMS } from './constants'
import { ProjectForm } from './ProjectForm'

const TAKE = 20

export function ProjectsPage() {
  useDocumentTitle('Projects')
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { refreshUser } = useAuth()
  const [params, setParams] = useSearchParams()
  const [search, setSearch] = useState('')
  const [ecosystem, setEcosystem] = useState<Ecosystem | ''>('')
  const [status, setStatus] = useState<'ACTIVE' | 'ARCHIVED' | ''>('ACTIVE')
  const [mine, setMine] = useState(false)
  const [skip, setSkip] = useState(0)
  const debounced = useDebounced(search.trim())

  const query: ProjectQuery = {
    search: debounced || undefined,
    ecosystem: ecosystem || undefined,
    status: status || undefined,
    mine: mine || undefined,
    skip,
    take: TAKE,
  }
  const list = useQuery({
    queryKey: queryKeys.projects.list(query),
    queryFn: ({ signal }) => projectsApi.list(query, signal),
    placeholderData: keepPreviousData,
  })

  const registerOpen = params.get('register') === '1'
  const closeRegister = () => {
    params.delete('register')
    setParams(params, { replace: true })
    register.reset()
  }
  const register = useMutation({
    mutationFn: (body: RegisterProjectBody) => projectsApi.register(body),
    onSuccess: async (project) => {
      await Promise.all([qc.invalidateQueries({ queryKey: queryKeys.projects.all }), qc.invalidateQueries({ queryKey: queryKeys.overview }), refreshUser()])
      navigate(`/projects/${project.id}`)
    },
  })

  const resetPaging = <T,>(fn: (v: T) => void) => (v: T) => {
    fn(v)
    setSkip(0)
  }

  const columns: Column<ProjectListItem>[] = [
    {
      key: 'name',
      header: 'Project',
      cell: (p) => (
        <div className="min-w-0">
          <p className="font-medium text-ink">{p.name}</p>
          <p className="text-xs text-ink-muted">{p.githubFullName}</p>
        </div>
      ),
    },
    { key: 'eco', header: 'Ecosystem', cell: (p) => <Badge tone="outline">{p.ecosystem}</Badge> },
    { key: 'pkg', header: 'Package', cell: (p) => (p.packageName ? <span className="font-mono text-xs">{p.packageName}</span> : <span className="text-ink-subtle">—</span>) },
    { key: 'up', header: 'Depends on', align: 'right', cell: (p) => p._count.upstreamDependencies },
    { key: 'down', header: 'Dependents', align: 'right', cell: (p) => p._count.dependents },
    { key: 'maint', header: 'Maintainers', align: 'right', cell: (p) => p._count.maintainers },
    { key: 'status', header: 'Status', cell: (p) => <Badge tone={p.status === 'ACTIVE' ? 'success' : 'neutral'} dot>{p.status === 'ACTIVE' ? 'Active' : 'Archived'}</Badge> },
    { key: 'created', header: 'Registered', cell: (p) => <span className="text-ink-muted">{formatDate(p.createdAt)}</span> },
  ]

  return (
    <>
      <PageHeader
        title="Projects"
        description="Open-source projects registered from their GitHub repositories."
        actions={
          <Button icon="plus" onClick={() => setParams({ register: '1' })}>
            Register project
          </Button>
        }
      />
      <Card>
        <div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3.5">
          <div className="relative min-w-56 flex-1">
            <Input
              type="search"
              aria-label="Search projects"
              placeholder="Search by name, repository or package"
              value={search}
              onChange={(e) => resetPaging(setSearch)(e.target.value)}
              className="pl-9"
            />
            <svg aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-subtle" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></svg>
          </div>
          <Select aria-label="Ecosystem" className="w-40" value={ecosystem} onChange={(e) => resetPaging(setEcosystem)(e.target.value as Ecosystem | '')}>
            <option value="">All ecosystems</option>
            {ECOSYSTEMS.map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </Select>
          <Select aria-label="Status" className="w-36" value={status} onChange={(e) => resetPaging(setStatus)(e.target.value as 'ACTIVE' | 'ARCHIVED' | '')}>
            <option value="ACTIVE">Active</option>
            <option value="ARCHIVED">Archived</option>
            <option value="">Any status</option>
          </Select>
          <label className="flex items-center gap-2 text-[13px] text-ink-body">
            <input type="checkbox" className="size-4 accent-primary-600" checked={mine} onChange={(e) => resetPaging(setMine)(e.target.checked)} />
            Maintained by me
          </label>
        </div>
        <QueryView query={list}>
          {(page) =>
            page.items.length === 0 ? (
              <EmptyState
                icon="projects"
                title={debounced || ecosystem || mine ? 'No projects match these filters' : 'No projects registered yet'}
                description="Register a project from its GitHub repository URL to start mapping dependencies."
                action={<Button icon="plus" onClick={() => setParams({ register: '1' })}>Register project</Button>}
              />
            ) : (
              <>
                <Table caption="Projects" columns={columns} rows={page.items} rowKey={(p) => p.id} onRowClick={(p) => navigate(`/projects/${p.id}`)} />
                <Pagination skip={page.skip} take={page.take} total={page.total} onChange={setSkip} />
              </>
            )
          }
        </QueryView>
      </Card>

      <Dialog open={registerOpen} onClose={closeRegister} title="Register a project" description="NEXORA reads the owner and repository from the GitHub URL.">
        <ProjectForm submitting={register.isPending} error={register.error} onSubmit={(b) => register.mutate(b as RegisterProjectBody)} onCancel={closeRegister} />
      </Dialog>
    </>
  )
}
