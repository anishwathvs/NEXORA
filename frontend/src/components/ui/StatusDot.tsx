import { cn } from '../../lib/cn'

export type StatusTone = 'success' | 'warning' | 'danger' | 'neutral'

const tones: Record<StatusTone, string> = {
  success: 'bg-success shadow-[0_0_0_3px] shadow-success/20',
  warning: 'bg-warning shadow-[0_0_0_3px] shadow-warning/20',
  danger: 'bg-danger shadow-[0_0_0_3px] shadow-danger/20',
  neutral: 'bg-fg-subtle shadow-[0_0_0_3px] shadow-fg-subtle/20',
}

export function StatusDot({ tone, className }: { tone: StatusTone; className?: string }) {
  return <span aria-hidden className={cn('inline-block size-2 rounded-full', tones[tone], className)} />
}
