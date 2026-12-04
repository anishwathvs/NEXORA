import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { cn } from '../../lib/cn'
import { Icon } from './Icon'

export function PageHeader({
  title,
  description,
  actions,
  breadcrumbs,
}: {
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  breadcrumbs?: { label: string; to?: string }[]
}) {
  return (
    <header className="mb-6">
      {breadcrumbs?.length ? (
        <nav aria-label="Breadcrumb" className="mb-2 flex items-center gap-1 text-[13px] text-ink-muted">
          {breadcrumbs.map((b, i) => (
            <span key={`${b.label}-${i}`} className="flex items-center gap-1">
              {i > 0 ? <Icon name="chevronRight" size={14} className="text-ink-subtle" /> : null}
              {b.to ? (
                <Link to={b.to} className="hover:text-primary-700">
                  {b.label}
                </Link>
              ) : (
                <span className="text-ink">{b.label}</span>
              )}
            </span>
          ))}
        </nav>
      ) : null}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-[22px] leading-tight font-semibold tracking-tight text-ink">{title}</h1>
          {description ? <p className="mt-1 max-w-3xl text-sm text-ink-muted">{description}</p> : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
    </header>
  )
}

export function DescriptionList({ items, columns = 2 }: { items: { label: string; value: ReactNode }[]; columns?: 1 | 2 | 3 }) {
  return (
    <dl className={cn('grid gap-x-6 gap-y-4', columns === 3 ? 'sm:grid-cols-3' : columns === 2 ? 'sm:grid-cols-2' : '')}>
      {items.map((item) => (
        <div key={item.label} className="min-w-0">
          <dt className="text-xs font-medium text-ink-muted">{item.label}</dt>
          <dd className="mt-1 text-sm break-words text-ink">{item.value}</dd>
        </div>
      ))}
    </dl>
  )
}

export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
}: {
  tabs: { value: T; label: string; count?: number }[]
  value: T
  onChange: (v: T) => void
  label: string
}) {
  return (
    <div role="tablist" aria-label={label} className="flex gap-1 overflow-x-auto border-b border-line">
      {tabs.map((t) => {
        const active = t.value === value
        return (
          <button
            key={t.value}
            role="tab"
            type="button"
            aria-selected={active}
            onClick={() => onChange(t.value)}
            className={cn(
              '-mb-px flex items-center gap-2 border-b-2 px-3 py-2.5 text-[13px] font-medium whitespace-nowrap transition-colors',
              active ? 'border-primary-600 text-primary-700' : 'border-transparent text-ink-muted hover:text-ink',
            )}
          >
            {t.label}
            {t.count !== undefined ? (
              <span className={cn('rounded-full px-1.5 text-[11px] tabular', active ? 'bg-primary-50' : 'bg-surface-sunken')}>{t.count}</span>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}

export function Pagination({
  skip,
  take,
  total,
  onChange,
}: {
  skip: number
  take: number
  total: number
  onChange: (skip: number) => void
}) {
  if (total <= take) return null
  const from = skip + 1
  const to = Math.min(skip + take, total)
  return (
    <div className="flex items-center justify-between border-t border-line px-5 py-3 text-[13px] text-ink-muted">
      <span className="tabular">
        {from}–{to} of {total}
      </span>
      <div className="flex gap-1">
        <button
          type="button"
          className="rounded-md p-1.5 hover:bg-surface-muted disabled:opacity-40"
          disabled={skip === 0}
          onClick={() => onChange(Math.max(0, skip - take))}
          aria-label="Previous page"
        >
          <Icon name="chevronLeft" size={16} />
        </button>
        <button
          type="button"
          className="rounded-md p-1.5 hover:bg-surface-muted disabled:opacity-40"
          disabled={to >= total}
          onClick={() => onChange(skip + take)}
          aria-label="Next page"
        >
          <Icon name="chevronRight" size={16} />
        </button>
      </div>
    </div>
  )
}

/** Monospace value with an optional external link (tx hashes, addresses). */
export function Mono({ children, href, title }: { children: ReactNode; href?: string; title?: string }) {
  const cls = 'font-mono text-[12.5px]'
  return href ? (
    <a href={href} target="_blank" rel="noreferrer noopener" title={title} className={cn(cls, 'inline-flex items-center gap-1 text-primary-700 underline underline-offset-2 hover:decoration-2')}>
      {children}
      <Icon name="external" size={12} />
    </a>
  ) : (
    <span title={title} className={cn(cls, 'text-ink')}>
      {children}
    </span>
  )
}
