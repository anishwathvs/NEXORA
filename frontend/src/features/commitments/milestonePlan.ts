import type { MilestoneInput } from '../../lib/api/commitments'

/** Editor row for one milestone (string inputs, validated before sending). */
export interface MilestoneRow {
  title: string
  amount: string
  deadlineDays: string
  requiredApprovals: string
}

export const MAX_MILESTONES = 10
const AMOUNT = /^\d{1,20}(\.\d{1,18})?$/
const SCALE = 10n ** 18n

/** Exact decimal sum of amount strings (up to 18 decimals); null if any is invalid. */
export function sumAmounts(amounts: string[]): string | null {
  let total = 0n
  for (const raw of amounts) {
    const a = raw.trim()
    if (!AMOUNT.test(a)) return null
    const [whole, frac = ''] = a.split('.')
    total += BigInt(whole) * SCALE + BigInt(frac.padEnd(18, '0'))
  }
  const whole = total / SCALE
  const frac = (total % SCALE).toString().padStart(18, '0').replace(/0+$/, '')
  return frac ? `${whole}.${frac}` : whole.toString()
}

export function milestoneRowErrors(row: MilestoneRow): Partial<Record<keyof MilestoneRow, string>> {
  const e: Partial<Record<keyof MilestoneRow, string>> = {}
  if (!row.title.trim()) e.title = 'Name the milestone'
  if (!AMOUNT.test(row.amount.trim()) || !/[1-9]/.test(row.amount)) e.amount = 'Positive amount'
  const days = Number(row.deadlineDays)
  if (!Number.isInteger(days) || days < 1 || days > 365) e.deadlineDays = '1–365'
  const approvals = Number(row.requiredApprovals)
  if (!Number.isInteger(approvals) || approvals < 1 || approvals > 10) e.requiredApprovals = '1–10'
  return e
}

/**
 * What the commitment derives from its plan (the registry stores the same):
 * total amount, longest deadline and highest approval threshold.
 */
export function derivedTerms(rows: MilestoneRow[]) {
  return {
    amount: sumAmounts(rows.map((r) => r.amount)),
    deadlineDays: Math.max(...rows.map((r) => Number(r.deadlineDays) || 0)),
    requiredApprovals: Math.max(...rows.map((r) => Number(r.requiredApprovals) || 0)),
  }
}

export function toMilestoneInputs(rows: MilestoneRow[]): MilestoneInput[] {
  return rows.map((r) => ({
    title: r.title.trim(),
    amount: r.amount.trim(),
    deadlineDays: Number(r.deadlineDays),
    requiredApprovals: Number(r.requiredApprovals),
  }))
}

/**
 * The milestone a submission belongs to, and the approval threshold and
 * deadline that apply to it (the milestone's own, falling back to the
 * commitment's for data without milestones).
 */
export function submissionTerms<M extends { index: number; title: string; requiredApprovals: number; deadlineAt?: string | null }>(
  milestones: M[] | undefined,
  milestoneIndex: number,
  commitment: { requiredApprovals: number; deadlineAt?: string | null },
): { milestone: M | null; label: string | null; requiredApprovals: number; deadlineAt: string | null } {
  const milestone = milestones?.find((m) => m.index === milestoneIndex) ?? null
  return {
    milestone,
    label: milestone && (milestones?.length ?? 0) > 1 ? `Milestone ${milestone.index + 1}: ${milestone.title}` : null,
    requiredApprovals: milestone?.requiredApprovals ?? commitment.requiredApprovals,
    deadlineAt: milestone?.deadlineAt ?? commitment.deadlineAt ?? null,
  }
}
