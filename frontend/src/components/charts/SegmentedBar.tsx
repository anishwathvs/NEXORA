import { useState } from 'react'
import { formatCount } from '../../lib/format'

export interface Segment {
  key: string
  label: string
  value: number
  color: string
  /** Text colour inside the block, chosen by the fill's luminance. */
  ink: 'light' | 'dark'
  detail?: string
}

/**
 * Tall segmented bar: one whole split into parts (≤ 6). Each block prints its
 * count when it fits; the legend lists names and counts in block order and
 * doubles as the table view.
 */
export function SegmentedBar({ segments, label }: { segments: Segment[]; label: string }) {
  const [active, setActive] = useState<string | null>(null)
  const total = segments.reduce((s, x) => s + x.value, 0)
  const visible = segments.filter((s) => s.value > 0)
  const current = segments.find((s) => s.key === active)

  return (
    <div>
      <div className="relative">
        <div
          role="img"
          aria-label={`${label}: ${segments.map((s) => `${s.label} ${s.value}`).join(', ')}`}
          className="flex h-7 w-full gap-[2px] overflow-hidden rounded-[4px] bg-surface-sunken"
        >
          {visible.map((s) => {
            const pct = (s.value / total) * 100
            return (
              <div
                key={s.key}
                tabIndex={0}
                aria-label={`${s.label}: ${s.value} (${Math.round(pct)}%)`}
                onMouseEnter={() => setActive(s.key)}
                onMouseLeave={() => setActive(null)}
                onFocus={() => setActive(s.key)}
                onBlur={() => setActive(null)}
                className="flex h-full min-w-[6px] items-center rounded-[4px] px-2 text-xs font-semibold transition-opacity outline-none focus-visible:ring-2 focus-visible:ring-navy"
                style={{
                  width: `${pct}%`,
                  background: s.color,
                  color: s.ink === 'light' ? '#ffffff' : '#0b0b0b',
                  opacity: active && active !== s.key ? 0.55 : 1,
                }}
              >
                {pct >= 8 ? <span className="tabular">{s.value}</span> : null}
              </div>
            )
          })}
        </div>
        {current ? (
          <div role="tooltip" className="pointer-events-none absolute -top-2 left-1/2 z-10 -translate-x-1/2 -translate-y-full rounded-lg border border-line bg-surface px-3 py-2 text-xs shadow-raised">
            <p className="font-semibold text-ink">{current.label}</p>
            <p className="text-ink-muted tabular">
              {formatCount(current.value)} of {formatCount(total)} · {Math.round((current.value / total) * 100)}%
            </p>
            {current.detail ? <p className="mt-0.5 text-ink-muted">{current.detail}</p> : null}
          </div>
        ) : null}
      </div>
      <ul className="mt-4 grid gap-x-6 gap-y-2 sm:grid-cols-2">
        {segments.map((s) => (
          <li key={s.key} className="flex items-center gap-2 text-[13px]">
            <span aria-hidden="true" className="size-2.5 shrink-0 rounded-[3px]" style={{ background: s.color }} />
            <span className="text-ink-body">{s.label}</span>
            <span className="ml-auto font-medium text-ink tabular">{formatCount(s.value)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
