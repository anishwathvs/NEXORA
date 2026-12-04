import { z } from 'zod';
import {
  amountSchema,
  ethAddressSchema,
  paginationSchema,
} from '../../common/validation/schemas.js';

export const eventTypeSchema = z.enum([
  'RELEASE',
  'BREAKING_CHANGE',
  'SECURITY_ADVISORY',
  'DEPRECATION',
  'MAINTAINER_ABANDONMENT',
  'MIGRATION_COMPLETED',
]);
export const severitySchema = z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);
export const commitmentStatusSchema = z.enum([
  'DRAFT',
  'ACTIVE',
  'TRIGGERED',
  'MIGRATION_SUBMITTED',
  'APPROVED',
  'EXECUTING',
  'EXECUTED',
  'EXPIRED',
  'CANCELLED',
]);

/** WHEN — the triggering upstream event. */
const triggerSchema = z.object({ eventType: eventTypeSchema }).strict();

/** IF — conditions on the event and on the migration evidence. */
const conditionsSchema = z
  .object({
    minSeverity: severitySchema.nullable().optional(),
    requireMajorVersionBump: z.boolean().default(false),
    requiredApprovals: z.number().int().min(1).max(10).default(1),
    deadlineDays: z.number().int().min(1).max(365),
    requireFullFunding: z.boolean().default(false),
  })
  .strict();

/**
 * Partial IF for updates. Built without defaults: `.partial()` keeps zod
 * defaults, which would silently reset fields the client did not send.
 */
const conditionsUpdateSchema = z
  .object({
    minSeverity: severitySchema.nullable().optional(),
    requireMajorVersionBump: z.boolean().optional(),
    requiredApprovals: z.number().int().min(1).max(10).optional(),
    deadlineDays: z.number().int().min(1).max(365).optional(),
    requireFullFunding: z.boolean().optional(),
  })
  .strict();

/** THEN — the economic action. */
const actionSchema = z
  .object({
    type: z.enum(['FUND_MIGRATION']).default('FUND_MIGRATION'),
    amount: amountSchema,
    tokenSymbol: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9]{1,16}$/, 'must be 1–16 alphanumeric characters')
      .transform((s) => s.toUpperCase()),
    tokenAddress: ethAddressSchema.optional(),
    recipientAddress: ethAddressSchema.optional(),
  })
  .strict();

/**
 * Optional milestone plan. Allocations must add up to the action amount;
 * conditions.deadlineDays and conditions.requiredApprovals must equal the
 * longest milestone deadline and the highest milestone threshold. Omitted:
 * one milestone with the whole amount, deadline and threshold (v1 behaviour).
 */
export const milestonesSchema = z
  .array(
    z
      .object({
        title: z.string().trim().min(1).max(140),
        amount: amountSchema,
        deadlineDays: z.number().int().min(1).max(365),
        requiredApprovals: z.number().int().min(1).max(10),
      })
      .strict(),
  )
  .min(1)
  .max(10);

export const createCommitmentSchema = z
  .object({
    title: z.string().trim().min(3).max(140),
    description: z.string().trim().max(2000).optional(),
    sponsorProjectId: z.uuid(),
    upstreamProjectId: z.uuid(),
    downstreamProjectId: z.uuid(),
    trigger: triggerSchema,
    conditions: conditionsSchema,
    action: actionSchema,
    milestones: milestonesSchema.optional(),
  })
  .strict();
export type CreateCommitmentDto = z.infer<typeof createCommitmentSchema>;

export const updateCommitmentSchema = z
  .object({
    title: z.string().trim().min(3).max(140).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    trigger: triggerSchema.optional(),
    conditions: conditionsUpdateSchema.optional(),
    action: actionSchema.partial().optional(),
    milestones: milestonesSchema.optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'provide at least one field');
export type UpdateCommitmentDto = z.infer<typeof updateCommitmentSchema>;

export const listCommitmentsSchema = paginationSchema.extend({
  projectId: z.uuid().optional(),
  role: z.enum(['sponsor', 'upstream', 'downstream', 'any']).default('any'),
  status: commitmentStatusSchema.optional(),
  fundingStatus: z
    .enum(['UNFUNDED', 'PARTIALLY_FUNDED', 'FUNDED', 'RELEASED', 'REFUNDED'])
    .optional(),
  /** Only commitments touching a project the caller maintains. */
  mine: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .default(false),
});
export type ListCommitmentsDto = z.infer<typeof listCommitmentsSchema>;
