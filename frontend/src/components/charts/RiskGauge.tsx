import type { RiskLevel } from '../../lib/api/types'
import { riskLevelMeta } from '../ui/StatusBadge'
import { Badge } from '../ui'
import { Meter } from './Meter'
import { riskTone } from './riskTone'

/** The backend's 0–100 score, shown as-is with its level. */
export function RiskScore({ score, level, size = 'md' }: { score: number; level: RiskLevel; size?: 'sm' | 'md' | 'lg' }) {
  if (size === 'sm') {
    return (
      <div className="flex min-w-36 items-center gap-2.5">
        <span className="w-7 text-right text-[13px] font-semibold text-ink tabular">{score}</span>
        <Meter value={score} max={100} tone={riskTone[level]} label={`Risk score ${score} of 100, ${riskLevelMeta[level].label}`} />
      </div>
    )
  }
  return (
    <div>
      <div className="flex items-end gap-3">
        <span className={size === 'lg' ? 'text-5xl leading-none font-semibold text-ink' : 'text-3xl leading-none font-semibold text-ink'}>{score}</span>
        <span className="pb-1 text-sm text-ink-muted">/ 100</span>
        <Badge tone={riskLevelMeta[level].tone} dot className="mb-1 ml-auto">
          {riskLevelMeta[level].label}
        </Badge>
      </div>
      <Meter className="mt-3" value={score} max={100} tone={riskTone[level]} label={`Risk score ${score} of 100`} />
      <div className="mt-1.5 flex justify-between text-[11px] text-ink-subtle tabular">
        <span>0</span>
        <span>25</span>
        <span>50</span>
        <span>75</span>
        <span>100</span>
      </div>
    </div>
  )
}
