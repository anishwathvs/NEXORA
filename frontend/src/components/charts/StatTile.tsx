import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { formatCount } from '../../lib/format'
import { Icon, type IconName } from '../ui'

/** A single headline number from the API. No deltas: the API has no history. */
export function StatTile({
  label,
  value,
  detail,
  icon,
  to,
}: {
  label: string
  value: number
  detail?: ReactNode
  icon: IconName
  to?: string
}) {
  const body = (
    <>
      <div className="flex items-center justify-between">
        <p className="text-[13px] font-medium text-ink-muted">{label}</p>
        <span className="grid size-8 place-items-center rounded-lg bg-primary-50 text-primary-600">
          <Icon name={icon} size={16} />
        </span>
      </div>
      <p className="mt-2 text-[28px] leading-none font-semibold text-ink">{formatCount(value)}</p>
      {detail ? <p className="mt-2 text-xs text-ink-muted">{detail}</p> : null}
    </>
  )
  const cls = 'block rounded-card border border-line bg-surface p-5 shadow-card'
  return to ? (
    <Link to={to} className={`${cls} transition-shadow hover:shadow-raised`}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  )
}
