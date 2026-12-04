import type { GraphData } from '../../lib/api/types'

export const NODE_WIDTH = 232
export const NODE_HEIGHT = 84
const COLUMN_GAP = 120
const ROW_GAP = 28

/**
 * Left-to-right layered layout: upstream projects on the left, dependents to
 * the right. With a root project the server's depth is used as the column;
 * otherwise each node goes one column right of its deepest upstream.
 * Positions only — no data is derived here.
 */
export function layoutGraph(graph: GraphData): Map<string, { x: number; y: number }> {
  const column = new Map<string, number>()
  if (graph.rootProjectId) {
    for (const n of graph.nodes) column.set(n.id, n.data.depth ?? 0)
  } else {
    const incoming = new Map<string, string[]>()
    for (const e of graph.edges) incoming.set(e.target, [...(incoming.get(e.target) ?? []), e.source])
    const visiting = new Set<string>()
    const depthOf = (id: string): number => {
      const known = column.get(id)
      if (known !== undefined) return known
      if (visiting.has(id)) return 0 // the server rejects cycles; guard anyway
      visiting.add(id)
      const parents = incoming.get(id) ?? []
      const d = parents.length === 0 ? 0 : Math.max(...parents.map(depthOf)) + 1
      visiting.delete(id)
      column.set(id, d)
      return d
    }
    for (const n of graph.nodes) depthOf(n.id)
  }

  const byColumn = new Map<number, typeof graph.nodes>()
  for (const n of graph.nodes) {
    const c = column.get(n.id) ?? 0
    byColumn.set(c, [...(byColumn.get(c) ?? []), n])
  }
  const tallest = Math.max(1, ...[...byColumn.values()].map((nodes) => nodes.length))
  const positions = new Map<string, { x: number; y: number }>()
  for (const [c, nodes] of byColumn) {
    nodes.sort((a, b) => a.data.name.localeCompare(b.data.name))
    const offset = ((tallest - nodes.length) * (NODE_HEIGHT + ROW_GAP)) / 2
    nodes.forEach((n, i) => positions.set(n.id, { x: c * (NODE_WIDTH + COLUMN_GAP), y: offset + i * (NODE_HEIGHT + ROW_GAP) }))
  }
  return positions
}
