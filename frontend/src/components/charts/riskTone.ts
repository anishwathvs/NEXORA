import type { RiskLevel } from '../../lib/api/types'

export const riskTone: Record<RiskLevel, 'success' | 'blue' | 'serious' | 'danger'> = {
  LOW: 'success',
  MEDIUM: 'blue',
  HIGH: 'serious',
  CRITICAL: 'danger',
}
