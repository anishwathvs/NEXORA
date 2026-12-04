import { Prisma } from '../../generated/prisma/client.js';

/**
 * Milestone rules shared by the API and the chain integration. They mirror
 * CommitmentRegistry._validateMilestones so a plan the API accepts can always
 * be registered on-chain.
 */

export const MAX_MILESTONES = 10;

export interface MilestoneTerms {
  title: string;
  amount: string;
  deadlineDays: number;
  requiredApprovals: number;
}

/** The single milestone of a commitment created without a milestone plan. */
export function defaultMilestone(terms: {
  amount: string;
  deadlineDays: number;
  requiredApprovals: number;
}): MilestoneTerms {
  return { title: 'Full migration', ...terms };
}

/**
 * Checks a plan against the commitment terms: 1–10 milestones, each positive,
 * allocations summing exactly to the amount, and the commitment's deadline and
 * approval threshold equal to the longest milestone deadline and the highest
 * milestone threshold (what the registry derives and stores).
 */
export function validateMilestonePlan(
  milestones: MilestoneTerms[],
  commitment: {
    amount: string;
    deadlineDays: number;
    requiredApprovals: number;
  },
): string[] {
  const errors: string[] = [];
  if (milestones.length < 1 || milestones.length > MAX_MILESTONES) {
    errors.push(`a commitment has between 1 and ${MAX_MILESTONES} milestones`);
    return errors;
  }
  let total = new Prisma.Decimal(0);
  milestones.forEach((m, i) => {
    const amount = new Prisma.Decimal(m.amount);
    if (amount.lte(0))
      errors.push(`milestone ${i + 1}: amount must be greater than zero`);
    total = total.plus(amount);
    if (
      !Number.isInteger(m.deadlineDays) ||
      m.deadlineDays < 1 ||
      m.deadlineDays > 365
    )
      errors.push(
        `milestone ${i + 1}: deadlineDays must be an integer between 1 and 365`,
      );
    if (
      !Number.isInteger(m.requiredApprovals) ||
      m.requiredApprovals < 1 ||
      m.requiredApprovals > 10
    )
      errors.push(
        `milestone ${i + 1}: requiredApprovals must be an integer between 1 and 10`,
      );
  });
  if (!total.eq(new Prisma.Decimal(commitment.amount)))
    errors.push(
      `milestone allocations add up to ${total.toFixed()}, not the commitment amount ${new Prisma.Decimal(commitment.amount).toFixed()}`,
    );
  const longest = Math.max(...milestones.map((m) => m.deadlineDays));
  const highest = Math.max(...milestones.map((m) => m.requiredApprovals));
  if (commitment.deadlineDays !== longest)
    errors.push(
      `deadlineDays must equal the longest milestone deadline (${longest})`,
    );
  if (commitment.requiredApprovals !== highest)
    errors.push(
      `requiredApprovals must equal the highest milestone threshold (${highest})`,
    );
  return errors;
}

/** Commitment-level outcome once no milestone is pending or open. */
export function settledOutcome(
  statuses: readonly string[],
): 'OPEN' | 'EXECUTED' | 'EXPIRED' {
  if (statuses.some((s) => s === 'PENDING' || s === 'OPEN')) return 'OPEN';
  return statuses.includes('RELEASED') ? 'EXECUTED' : 'EXPIRED';
}
