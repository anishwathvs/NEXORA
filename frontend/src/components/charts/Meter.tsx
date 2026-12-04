import { cn } from '../../lib/cn'

/**
 * Horizontal meter: fill = value / max. The unfilled track is neutral so an
 * empty or low value never reads as partly filled.
 */
export function Meter({
  value,
  max,
  label,
  tone = 'blue',
  className,
}: {
  value: number
  max: number
  label: string
  tone?: 'blue' | 'teal' | 'success' | 'warning' | 'serious' | 'danger'
  className?: string
}) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0
  const fill = {
    blue: 'bg-primary-600',
    teal: 'bg-teal-600',
    success: 'bg-success-500',
    warning: 'bg-warning-500',
    serious: 'bg-serious-500',
    danger: 'bg-danger-500',
  }[tone]
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
      className={cn('h-2 w-full overflow-hidden rounded-full', 'bg-line', className)}
    >
      <div className={cn('h-full rounded-full', fill)} style={{ width: `${pct}%` }} />
    </div>
  )
}
