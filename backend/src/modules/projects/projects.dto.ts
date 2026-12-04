import { z } from 'zod';
import {
  ethAddressSchema,
  paginationSchema,
} from '../../common/validation/schemas.js';

export const ecosystemSchema = z.enum([
  'NPM',
  'PYPI',
  'MAVEN',
  'CARGO',
  'GO',
  'RUBYGEMS',
  'NUGET',
  'OTHER',
]);

export const registerProjectSchema = z
  .object({
    repositoryUrl: z.string().trim().max(300),
    name: z.string().trim().min(1).max(100).optional(),
    description: z.string().trim().max(1000).optional(),
    ecosystem: ecosystemSchema.default('OTHER'),
    packageName: z.string().trim().min(1).max(214).optional(),
    homepageUrl: z
      .url({ protocol: /^https?$/ })
      .max(300)
      .optional(),
    payoutAddress: ethAddressSchema.optional(),
  })
  .strict();
export type RegisterProjectDto = z.infer<typeof registerProjectSchema>;

export const updateProjectSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    description: z.string().trim().max(1000).nullable().optional(),
    ecosystem: ecosystemSchema.optional(),
    packageName: z.string().trim().min(1).max(214).nullable().optional(),
    homepageUrl: z
      .url({ protocol: /^https?$/ })
      .max(300)
      .nullable()
      .optional(),
    payoutAddress: ethAddressSchema.nullable().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'provide at least one field');
export type UpdateProjectDto = z.infer<typeof updateProjectSchema>;

export const listProjectsSchema = paginationSchema.extend({
  search: z.string().trim().min(1).max(100).optional(),
  ecosystem: ecosystemSchema.optional(),
  status: z.enum(['ACTIVE', 'ARCHIVED']).optional(),
  mine: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});
export type ListProjectsDto = z.infer<typeof listProjectsSchema>;

export const addMaintainerSchema = z
  .object({
    userId: z.uuid().optional(),
    walletAddress: ethAddressSchema.optional(),
  })
  .strict()
  .refine(
    (v) => Boolean(v.userId) !== Boolean(v.walletAddress),
    'provide exactly one of userId or walletAddress',
  );
export type AddMaintainerDto = z.infer<typeof addMaintainerSchema>;
