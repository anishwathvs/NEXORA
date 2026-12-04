import type { ReactNode } from 'react'
import { cn } from '../../lib/cn'

export type Tone = 'neutral' | 'blue' | 'navy' | 'teal' | 'success' | 'warning' | 'danger' | 'outline'

const tones: Record<Tone, string> = {
  neutral: 'bg-surface-sunken text-ink-muted',
  blue: 'bg-primary-50 text-primary-700 ring-1 ring-inset ring-primary-200',
  navy: 'bg-navy text-white',
  teal: 'bg-teal-50 text-teal-700 ring-1 ring-inset ring-teal-100',
  success: 'bg-success-50 text-success-600 ring-1 ring-inset ring-success-500/20',
  warning: 'bg-warning-50 text-warning-700 ring-1 ring-inset ring-warning-500/30',
  danger: 'bg-danger-50 text-danger-700 ring-1 ring-inset ring-danger-500/20',
  outline: 'text-ink-muted ring-1 ring-inset ring-line-strong',
}

const dots: Record<Tone, string> = {
  neutral: 'bg-ink-subtle',
  blue: 'bg-primary-600',
  navy: 'bg-white',
  teal: 'bg-teal-600',
  success: 'bg-success-500',
  warning: 'bg-warning-500',
  danger: 'bg-danger-500',
  outline: 'bg-ink-subtle',
}

export function Badge({
  tone = 'neutral',
  dot,
  className,
  children,
  title,
}: {
  tone?: Tone
  dot?: boolean
  className?: string
  children: ReactNode
  title?: string
}) {
  return (
    <span
      title={title}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium whitespace-nowrap',
        tones[tone],
        className,
      )}
    >
      {dot ? <span aria-hidden="true" className={cn('size-1.5 rounded-full', dots[tone])} /> : null}
      {children}
    </span>
  )
}
