import { z } from 'zod';
import { paginationSchema } from '../../common/validation/schemas.js';
import { severitySchema } from '../commitments/commitments.dto.js';

export const registerEventSchema = z
  .object({
    projectId: z.uuid(),
    // MIGRATION_COMPLETED is reserved for the Chain Reaction Engine.
    type: z.enum([
      'RELEASE',
      'BREAKING_CHANGE',
      'SECURITY_ADVISORY',
      'DEPRECATION',
      'MAINTAINER_ABANDONMENT',
    ]),
    severity: severitySchema,
    title: z.string().trim().min(3).max(200),
    description: z.string().trim().max(5000).optional(),
    version: z.string().trim().min(1).max(64).optional(),
    previousVersion: z.string().trim().min(1).max(64).optional(),
    sourceUrl: z
      .url({ protocol: /^https$/ })
      .max(500)
      .optional(),
    externalId: z.string().trim().min(1).max(200).optional(),
    /** Security advisories: the vulnerable versions, e.g. "<1.9.1". */
    affectedRange: z.string().trim().min(1).max(200).optional(),
    /**
     * MANUAL: a maintainer vouches for a real event. GITHUB: has a GitHub
     * URL to verify. SIMULATED: a labelled demonstration event that never
     * settles on-chain automatically.
     */
    source: z.enum(['MANUAL', 'GITHUB', 'SIMULATED']).default('MANUAL'),
    occurredAt: z.coerce
      .date()
      .refine(
        (d) => d.getTime() <= Date.now() + 5 * 60 * 1000,
        'occurredAt cannot be in the future',
      )
      .optional(),
    /** Process immediately after registration. */
    process: z.boolean().default(false),
  })
  .strict();
export type RegisterEventDto = z.infer<typeof registerEventSchema>;

export const listEventsSchema = paginationSchema.extend({
  projectId: z.uuid().optional(),
  type: z
    .enum([
      'RELEASE',
      'BREAKING_CHANGE',
      'SECURITY_ADVISORY',
      'DEPRECATION',
      'MAINTAINER_ABANDONMENT',
      'MIGRATION_COMPLETED',
    ])
    .optional(),
  status: z.enum(['RECEIVED', 'PROCESSING', 'PROCESSED', 'FAILED']).optional(),
});
export type ListEventsDto = z.infer<typeof listEventsSchema>;
