import '@xyflow/react/dist/style.css'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Background, Controls, MarkerType, ReactFlow, type Connection, type Edge, type NodeTypes, type OnEdgesChange, type OnNodesChange } from '@xyflow/react'
import { useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { RiskScore } from '../../components/charts/RiskGauge'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { QueryView } from '../../components/QueryView'
import { Alert, Badge, Button, ButtonLink, Card, CardBody, CardHeader, DescriptionList, EmptyState, Icon, PageHeader, Select, Skeleton, Table } from '../../components/ui'
import { dependenciesApi } from '../../lib/api/dependencies'
import { riskApi } from '../../lib/api/misc'
import { queryKeys } from '../../lib/api/queryKeys'
import type { GraphData } from '../../lib/api/types'
import { useAuth } from '../../lib/auth/context'
import { humanize } from '../../lib/format'
import { useDocumentTitle, useProjectOptions } from '../../lib/hooks'
import { AddDependencyDialog } from '../dependencies/AddDependencyDialog'
import { layoutGraph } from './layout'
import { ProjectNode, type ProjectFlowNode } from './ProjectNode'

const nodeTypes: NodeTypes = { project: ProjectNode as NodeTypes[string] }
const RISK_LIMIT = 50

type Direction = 'both' | 'upstream' | 'downstream'
type Selection = { kind: 'node'; id: string } | { kind: 'edge'; id: string } | null

export default function GraphPage() {
  useDocumentTitle('Dependency graph')
  const projects = useProjectOptions()
  const [params, setParams] = useSearchParams()
  const root = params.get('root') ?? ''
  const [direction, setDirection] = useState<Direction>('both')
  const [depth, setDepth] = useState(3)
  const [adding, setAdding] = useState<{ upstream?: string; downstream?: string } | null>(null)
  const q = root ? { rootProjectId: root, direction, depth } : {}
  const graph = useQuery({ queryKey: queryKeys.dependencies.graph(q), queryFn: () => dependenciesApi.graph(q) })

  return (
    <>
      <PageHeader
        title="Dependency graph"
        description="Arrows point from an upstream project to the projects that depend on it. Edge labels show open commitments covering the dependency."
        actions={
          <>
            <Button variant="secondary" icon="refresh" loading={graph.isFetching && !graph.isPending} onClick={() => void graph.refetch()}>
              Refresh
            </Button>
            <Button icon="plus" onClick={() => setAdding({})}>
              Add dependency
            </Button>
          </>
        }
      />
      <Card className="mb-4 flex flex-wrap items-center gap-3 px-5 py-3.5">
        <Select aria-label="Focus project" className="w-64" value={root} onChange={(e) => setParams(e.target.value ? { root: e.target.value } : {})}>
          <option value="">Whole registry</option>
          {(projects.data?.items ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              Focus: {p.name}
            </option>
          ))}
        </Select>
        <Select aria-label="Direction" className="w-56" value={direction} disabled={!root} onChange={(e) => setDirection(e.target.value as Direction)}>
          <option value="both">Upstream & downstream</option>
          <option value="upstream">Upstream only</option>
          <option value="downstream">Downstream only</option>
        </Select>
        <Select aria-label="Depth" className="w-32" value={String(depth)} disabled={!root} onChange={(e) => setDepth(Number(e.target.value))}>
          {[1, 2, 3, 4, 5, 6, 8, 10].map((d) => (
            <option key={d} value={d}>
              {d} hop{d > 1 ? 's' : ''}
            </option>
          ))}
        </Select>
        <span className="ml-auto flex flex-wrap items-center gap-4 text-xs text-ink-muted">
          <span className="flex items-center gap-1.5"><span className="h-0.5 w-6 rounded bg-teal-600" /> Covered by a commitment</span>
          <span className="flex items-center gap-1.5"><span className="h-0.5 w-6 rounded bg-line-strong" /> No open commitment</span>
        </span>
      </Card>
      <QueryView query={graph} loading={<Skeleton className="h-[620px] rounded-card" />}>
        {(g) =>
          g.nodes.length === 0 ? (
            <Card>
              <EmptyState icon="graph" title="No projects to show" description="Register projects and declare their dependencies to build the graph." action={<ButtonLink to="/projects?register=1" variant="primary">Register project</ButtonLink>} />
            </Card>
          ) : (
            <GraphCanvas graph={g} onConnect={(c) => setAdding({ upstream: c.source ?? undefined, downstream: c.target ?? undefined })} />
          )
        }
      </QueryView>
      {adding ? (
        <AddDependencyDialog
          key={`${adding.upstream}-${adding.downstream}`}
          open
          onClose={() => setAdding(null)}
          upstreamProjectId={adding.upstream}
          downstreamProjectId={adding.downstream}
        />
      ) : null}
    </>
  )
}

function GraphCanvas({ graph, onConnect }: { graph: GraphData; onConnect: (c: Connection) => void }) {
  const { user } = useAuth()
  const qc = useQueryClient()
  const [selection, setSelection] = useState<Selection>(null)
  const [removing, setRemoving] = useState(false)
  const detailsRef = useRef<HTMLDivElement>(null)
  const mine = useMemo(() => new Set(user?.maintainerships.map((m) => m.project.id)), [user])

  const riskIds = useMemo(() => graph.nodes.slice(0, RISK_LIMIT).map((n) => n.id), [graph])
  const risk = useQuery({ queryKey: queryKeys.risk.batch(riskIds), queryFn: () => riskApi.batch(riskIds), enabled: riskIds.length > 0 })
  const riskById = useMemo(() => new Map((risk.data?.items ?? []).map((r) => [r.projectId, r])), [risk.data])

  const nodes = useMemo<ProjectFlowNode[]>(() => {
    const pos = layoutGraph(graph)
    return graph.nodes.map((n) => ({
      id: n.id,
      type: 'project',
      position: pos.get(n.id) ?? { x: 0, y: 0 },
      data: { ...n.data, risk: riskById.get(n.id), mine: mine.has(n.id) },
      selected: selection?.kind === 'node' && selection.id === n.id,
    }))
  }, [graph, riskById, mine, selection])

  const edges = useMemo<Edge[]>(
    () =>
      graph.edges.map((e) => {
        const covered = e.data.activeCommitments > 0
        const color = covered ? '#0d9488' : '#b6c0cd'
        const selected = selection?.kind === 'edge' && selection.id === e.id
        return {
          id: e.id,
          source: e.source,
          target: e.target,
          selected,
          label: [e.data.versionRange, covered ? `${e.data.activeCommitments} commitment${e.data.activeCommitments > 1 ? 's' : ''}` : null].filter(Boolean).join(' · ') || undefined,
          labelStyle: { fontSize: 11, fill: '#334155' },
          labelBgStyle: { fill: '#ffffff' },
          labelBgPadding: [6, 3] as [number, number],
          labelBgBorderRadius: 4,
          style: { stroke: selected ? '#2563eb' : color, strokeWidth: selected ? 2.5 : 2 },
          markerEnd: { type: MarkerType.ArrowClosed, color: selected ? '#2563eb' : color, width: 16, height: 16 },
        }
      }),
    [graph, selection],
  )

  const selectedNode = selection?.kind === 'node' ? graph.nodes.find((n) => n.id === selection.id) : undefined
  const selectedEdge = selection?.kind === 'edge' ? graph.edges.find((e) => e.id === selection.id) : undefined
  const name = (id: string) => graph.nodes.find((n) => n.id === id)?.data.name ?? id
  // Keyboard selection inside the canvas (Tab to a node or edge, then Enter) arrives as a select change.
  const onNodesChange: OnNodesChange<ProjectFlowNode> = (changes) => {
    const s = changes.toArray().find((c) => c.type === 'select' && c.selected)
    if (s && 'id' in s) setSelection({ kind: 'node', id: s.id })
  }
  const onEdgesChange: OnEdgesChange = (changes) => {
    const s = changes.toArray().find((c) => c.type === 'select' && c.selected)
    if (s && 'id' in s) setSelection({ kind: 'edge', id: s.id })
  }
  const showDetails = (next: Selection) => {
    setSelection(next)
    requestAnimationFrame(() => detailsRef.current?.focus())
  }

  const remove = useMutation({
    mutationFn: (id: string) => dependenciesApi.remove(id),
    onSuccess: async () => {
      setRemoving(false)
      setSelection(null)
      await Promise.all([
        qc.invalidateQueries({ queryKey: queryKeys.dependencies.all }),
        qc.invalidateQueries({ queryKey: queryKeys.overview }),
        qc.invalidateQueries({ queryKey: queryKeys.risk.all }),
      ])
    },
  })

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
      <Card className="relative h-[620px] overflow-hidden">
        {graph.truncated ? (
          <div className="absolute top-3 left-3 z-10">
            <Badge tone="warning">Showing the first {graph.nodes.length} projects; focus a project to see its neighbourhood</Badge>
          </div>
        ) : null}
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          fitView
          fitViewOptions={{ padding: 0.2 }}
          minZoom={0.2}
          nodesDraggable={false}
          nodesConnectable
          onConnect={onConnect}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeClick={(_, n) => setSelection({ kind: 'node', id: n.id })}
          onEdgeClick={(_, e) => setSelection({ kind: 'edge', id: e.id })}
          onPaneClick={() => setSelection(null)}
          forceColorMode="light"
          proOptions={{ hideAttribution: true }}
          aria-label="Dependency graph"
        >
          <Background gap={20} size={1} color="#e3e8ef" />
          <Controls showInteractive={false} position="bottom-left" />
        </ReactFlow>
      </Card>

      <Card className="xl:self-start" ref={detailsRef} tabIndex={-1} aria-label="Selection details" role="region" aria-live="polite">
        {selectedNode ? (
          <>
            <CardHeader title={selectedNode.data.name} description={selectedNode.data.githubFullName} />
            <CardBody className="space-y-4">
              {riskById.get(selectedNode.id) ? (
                <RiskScore score={riskById.get(selectedNode.id)!.score} level={riskById.get(selectedNode.id)!.level} />
              ) : risk.isPending ? (
                <Skeleton className="h-12" />
              ) : (
                <p className="text-xs text-ink-muted">Risk not loaded for this node.</p>
              )}
              <DescriptionList
                columns={1}
                items={[
                  { label: 'Ecosystem', value: selectedNode.data.ecosystem ?? '—' },
                  { label: 'Package', value: selectedNode.data.packageName ?? '—' },
                  {
                    label: 'Position',
                    value: selectedNode.data.relation
                      ? selectedNode.data.relation === 'root'
                        ? 'Focused project'
                        : `${humanize(selectedNode.data.relation)}, ${Math.abs(selectedNode.data.depth ?? 0)} hop(s)`
                      : `${graph.edges.filter((e) => e.target === selectedNode.id).length} upstream · ${graph.edges.filter((e) => e.source === selectedNode.id).length} dependents`,
                  },
                ]}
              />
              <div className="flex flex-wrap gap-2">
                <ButtonLink size="sm" to={`/projects/${selectedNode.id}`}>Open project</ButtonLink>
                <ButtonLink size="sm" to={`/risk?project=${selectedNode.id}`}>Risk details</ButtonLink>
                <ButtonLink size="sm" to={`/graph?root=${selectedNode.id}`}>Focus</ButtonLink>
              </div>
            </CardBody>
          </>
        ) : selectedEdge ? (
          <>
            <CardHeader title="Dependency" description={`${name(selectedEdge.target)} depends on ${name(selectedEdge.source)}`} />
            <CardBody className="space-y-4">
              <DescriptionList
                columns={1}
                items={[
                  { label: 'Upstream', value: <Link className="text-primary-700 underline underline-offset-2 hover:decoration-2" to={`/projects/${selectedEdge.source}`}>{name(selectedEdge.source)}</Link> },
                  { label: 'Downstream', value: <Link className="text-primary-700 underline underline-offset-2 hover:decoration-2" to={`/projects/${selectedEdge.target}`}>{name(selectedEdge.target)}</Link> },
                  { label: 'Type', value: humanize(selectedEdge.data.dependencyType) },
                  { label: 'Version range', value: selectedEdge.data.versionRange ?? 'any' },
                  { label: 'Open commitments', value: selectedEdge.data.activeCommitments },
                ]}
              />
              {user?.role === 'ADMIN' || mine.has(selectedEdge.target) ? (
                selectedEdge.data.activeCommitments > 0 ? (
                  <p className="text-xs text-ink-muted">Dependencies with commitments cannot be removed.</p>
                ) : (
                  <Button size="sm" variant="danger" icon="trash" onClick={() => setRemoving(true)}>
                    Remove dependency
                  </Button>
                )
              ) : null}
            </CardBody>
          </>
        ) : (
          <CardBody>
            <div className="flex gap-2.5 text-[13px] text-ink-muted">
              <Icon name="info" size={16} className="mt-0.5 shrink-0 text-primary-600" />
              <div className="space-y-2">
                <p>Select a project or a dependency to see its details.</p>
                <p>Drag from the right handle of an upstream project to a dependent project to declare a dependency.</p>
              </div>
            </div>
            {risk.isError ? <Alert tone="warning" className="mt-4">Risk scores could not be loaded.</Alert> : null}
          </CardBody>
        )}
      </Card>

      <Card className="min-w-0 xl:col-span-2">
        <CardHeader
          title="Dependencies as a table"
          description="The same graph as text, for keyboard and screen-reader use. Upstream changes flow to the downstream project."
        />
        <Table
          caption="Dependencies in the graph"
          rows={graph.edges}
          rowKey={(e) => e.id}
          columns={[
            { key: 'up', header: 'Upstream', cell: (e) => name(e.source) },
            { key: 'down', header: 'Downstream (depends on it)', cell: (e) => name(e.target) },
            { key: 'range', header: 'Version range', cell: (e) => e.data.versionRange ?? 'any' },
            { key: 'type', header: 'Type', cell: (e) => humanize(e.data.dependencyType) },
            { key: 'covered', header: 'Open commitments', cell: (e) => (e.data.activeCommitments > 0 ? `${e.data.activeCommitments} (covered)` : 'None') },
            {
              key: 'details',
              header: <span className="sr-only">Actions</span>,
              align: 'right',
              cell: (e) => (
                <Button size="sm" variant="secondary" onClick={() => showDetails({ kind: 'edge', id: e.id })} aria-label={`Show details: ${name(e.target)} depends on ${name(e.source)}`}>
                  Details
                </Button>
              ),
            },
          ]}
        />
        {graph.edges.length === 0 ? <p className="px-5 py-4 text-[13px] text-ink-muted">No dependencies among the projects shown.</p> : null}
      </Card>

      <ConfirmDialog
        open={removing && Boolean(selectedEdge)}
        title="Remove dependency?"
        confirmLabel="Remove"
        danger
        pending={remove.isPending}
        error={remove.error}
        onConfirm={() => selectedEdge && remove.mutate(selectedEdge.id)}
        onClose={() => {
          setRemoving(false)
          remove.reset()
        }}
      >
        <p>
          {selectedEdge ? `${name(selectedEdge.target)} will no longer be recorded as depending on ${name(selectedEdge.source)}.` : null}
        </p>
      </ConfirmDialog>
    </div>
  )
}
