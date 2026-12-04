import type { ConditionCheck } from '../lib/api/types'
import { Icon } from './ui'

/** Condition checks exactly as the server evaluated them. */
export function ChecksList({ checks }: { checks: ConditionCheck[] }) {
  return (
    <ul className="mt-2 space-y-1">
      {checks.map((k) => (
        <li key={k.condition} className="flex items-start gap-2 text-xs">
          <Icon name={k.passed ? 'check' : 'close'} size={14} className={k.passed ? 'mt-px text-success-600' : 'mt-px text-danger-700'} />
          <span className={k.passed ? 'text-ink-body' : 'text-ink-muted'}>{k.detail}</span>
        </li>
      ))}
    </ul>
  )
}
