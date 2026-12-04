import type { ReactNode } from 'react'
import { ApiError, NetworkError, errorMessage } from '../../lib/api/client'
import { cn } from '../../lib/cn'
import { Button } from './Button'
import { Icon, type IconName } from './Icon'

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn('animate-pulse rounded-md bg-surface-sunken', className)} />
}

/** Placeholder rows while a list loads. */
export function LoadingRows({ rows = 4, label = 'Loading' }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-label={label} className="space-y-3 p-5">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-4">
          <Skeleton className="h-4 w-1/3" />
          <Skeleton className="h-4 w-1/5" />
          <Skeleton className="ml-auto h-4 w-16" />
        </div>
      ))}
    </div>
  )
}

export function EmptyState({
  icon = 'info',
  title,
  description,
  action,
  className,
  headingLevel = 3,
}: {
  /** 2 when the empty state sits directly under the page heading. */
  headingLevel?: 2 | 3
  icon?: IconName
  title: string
  description?: ReactNode
  action?: ReactNode
  className?: string
}) {
  const Heading = headingLevel === 2 ? 'h2' : 'h3'
  return (
    <div className={cn('flex flex-col items-center px-6 py-12 text-center', className)}>
      <span className="grid size-11 place-items-center rounded-full bg-primary-50 text-primary-600">
        <Icon name={icon} size={20} />
      </span>
      <Heading className="mt-3 text-sm font-semibold text-ink">{title}</Heading>
      {description ? <p className="mt-1 max-w-md text-[13px] text-ink-muted">{description}</p> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  )
}

/** Error panel that explains 401/403/404/409 and network failures. */
export function ErrorState({ error, onRetry, className }: { error: unknown; onRetry?: () => void; className?: string }) {
  let title = 'Something went wrong'
  let icon: IconName = 'alert'
  if (error instanceof NetworkError) title = 'Backend unreachable'
  else if (error instanceof ApiError) {
    if (error.isForbidden) {
      title = 'Not permitted'
      icon = 'lock'
    } else if (error.isNotFound) title = 'Not found'
    else if (error.isUnauthorized) title = 'Session expired'
    else if (error.isConflict) title = 'Conflict'
  }
  const retryable = !(error instanceof ApiError) || error.status >= 500 || error.status === 429
  return (
    <div role="alert" className={cn('flex flex-col items-center px-6 py-10 text-center', className)}>
      <span className="grid size-11 place-items-center rounded-full bg-danger-50 text-danger-700">
        <Icon name={icon} size={20} />
      </span>
      <h3 className="mt-3 text-sm font-semibold text-ink">{title}</h3>
      <p className="mt-1 max-w-md text-[13px] text-ink-muted">{errorMessage(error)}</p>
      {onRetry && retryable ? (
        <Button variant="secondary" size="sm" icon="refresh" className="mt-4" onClick={onRetry}>
          Try again
        </Button>
      ) : null}
    </div>
  )
}

type AlertTone = 'info' | 'warning' | 'danger' | 'success'
const alertStyles: Record<AlertTone, { box: string; icon: IconName }> = {
  info: { box: 'border-primary-200 bg-primary-50 text-navy', icon: 'info' },
  warning: { box: 'border-warning-500/30 bg-warning-50 text-warning-700', icon: 'alert' },
  danger: { box: 'border-danger-500/25 bg-danger-50 text-danger-700', icon: 'alert' },
  success: { box: 'border-success-500/25 bg-success-50 text-success-600', icon: 'check' },
}

export function Alert({
  tone = 'info',
  title,
  children,
  className,
  live = true,
}: {
  tone?: AlertTone
  /** false inside an existing live region, so the message is announced once. */
  live?: boolean
  title?: ReactNode
  children?: ReactNode
  className?: string
}) {
  const s = alertStyles[tone]
  return (
    <div role={live ? (tone === 'danger' ? 'alert' : 'status') : undefined} className={cn('flex gap-2.5 rounded-lg border px-3.5 py-3 text-[13px]', s.box, className)}>
      <Icon name={s.icon} size={16} className="mt-0.5 shrink-0" />
      <div className="min-w-0 space-y-0.5">
        {title ? <p className="font-semibold">{title}</p> : null}
        {children ? <div className="text-ink-body [&_li]:ml-4 [&_li]:list-disc">{children}</div> : null}
      </div>
    </div>
  )
}

/** Shown in place of a feature whose backend capability does not exist yet. */
export function UnavailableState({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 rounded-lg border border-dashed border-line-strong bg-surface-muted px-4 py-3.5 text-[13px]">
      <Icon name="lock" size={16} className="mt-0.5 shrink-0 text-ink-subtle" />
      <div>
        <p className="font-semibold text-ink">{title}</p>
        <div className="mt-0.5 text-ink-muted">{children}</div>
      </div>
    </div>
  )
}
