import { Handle, Position, type Node, type NodeProps } from '@xyflow/react'
import { riskTone } from '../../components/charts/riskTone'
import type { GraphNode, RiskLevel } from '../../lib/api/types'
import { cn } from '../../lib/cn'
import { NODE_HEIGHT, NODE_WIDTH } from './layout'

export type ProjectNodeData = GraphNode['data'] & {
  risk?: { score: number; level: RiskLevel }
  mine: boolean
  [key: string]: unknown
}
export type ProjectFlowNode = Node<ProjectNodeData, 'project'>

const riskDot: Record<string, string> = {
  success: 'bg-success-500',
  blue: 'bg-primary-600',
  serious: 'bg-serious-500',
  danger: 'bg-danger-500',
}

export function ProjectNode({ data, selected }: NodeProps<ProjectFlowNode>) {
  return (
    <div
      style={{ width: NODE_WIDTH, height: NODE_HEIGHT }}
      className={cn(
        'flex flex-col justify-between rounded-xl border bg-surface px-3.5 py-2.5 shadow-card transition-shadow',
        selected ? 'border-primary-600 ring-2 ring-primary-600/25' : data.relation === 'root' ? 'border-navy' : 'border-line-strong',
      )}
    >
      <Handle type="target" position={Position.Left} className="!size-2.5 !border-2 !border-surface !bg-ink-subtle" />
      <div className="min-w-0">
        <p className="flex items-center gap-1.5 truncate text-[13px] font-semibold text-ink">
          {data.relation === 'root' ? <span className="rounded bg-navy px-1 text-[10px] font-medium text-white">ROOT</span> : null}
          <span className="truncate">{data.name}</span>
        </p>
        <p className="truncate text-[11px] text-ink-muted">{data.githubFullName}</p>
      </div>
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="text-ink-subtle">
          {data.ecosystem}
          {data.mine ? ' · yours' : ''}
        </span>
        {data.risk ? (
          <span className="flex items-center gap-1 font-medium text-ink-body" title={`Risk ${data.risk.score}/100 (${data.risk.level})`}>
            <span className={cn('size-2 rounded-full', riskDot[riskTone[data.risk.level]])} />
            Risk {data.risk.score}
          </span>
        ) : null}
      </div>
      <Handle type="source" position={Position.Right} className="!size-2.5 !border-2 !border-surface !bg-primary-600" />
    </div>
  )
}
