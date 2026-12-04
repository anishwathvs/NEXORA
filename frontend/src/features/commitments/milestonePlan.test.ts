import { describe, expect, it } from 'vitest'
import { derivedTerms, milestoneRowErrors, submissionTerms, sumAmounts } from './milestonePlan'

describe('milestone plan', () => {
  it('sums decimal amounts exactly', () => {
    expect(sumAmounts(['0.1', '0.2'])).toBe('0.3')
    expect(sumAmounts(['600', '400'])).toBe('1000')
    expect(sumAmounts(['0.000000000000000001', '1'])).toBe('1.000000000000000001')
    expect(sumAmounts(['1', 'x'])).toBeNull()
  })

  it('derives the commitment terms from the plan', () => {
    expect(
      derivedTerms([
        { title: 'a', amount: '600', deadlineDays: '30', requiredApprovals: '1' },
        { title: 'b', amount: '400.5', deadlineDays: '10', requiredApprovals: '2' },
      ]),
    ).toEqual({ amount: '1000.5', deadlineDays: 30, requiredApprovals: 2 })
  })

  it('flags invalid rows', () => {
    expect(milestoneRowErrors({ title: '', amount: '0', deadlineDays: '400', requiredApprovals: '0' })).toEqual({
      title: 'Name the milestone',
      amount: 'Positive amount',
      deadlineDays: '1–365',
      requiredApprovals: '1–10',
    })
  })
})

describe('submissionTerms', () => {
  const commitment = { requiredApprovals: 2, deadlineAt: '2027-01-10T00:00:00.000Z' }
  const milestones = [
    { index: 0, title: 'API', requiredApprovals: 1, deadlineAt: '2027-01-01T00:00:00.000Z' },
    { index: 1, title: 'Docs', requiredApprovals: 2, deadlineAt: '2027-01-10T00:00:00.000Z' },
  ]
  it("uses the submission's milestone threshold and deadline", () => {
    expect(submissionTerms(milestones, 0, commitment)).toMatchObject({ label: 'Milestone 1: API', requiredApprovals: 1, deadlineAt: '2027-01-01T00:00:00.000Z' })
  })
  it('has no label for a single-milestone commitment and falls back to the commitment', () => {
    expect(submissionTerms([milestones[0]], 0, commitment).label).toBeNull()
    expect(submissionTerms(undefined, 0, commitment)).toMatchObject({ milestone: null, requiredApprovals: 2, deadlineAt: commitment.deadlineAt })
  })
})
