import { z } from 'zod';
import { paginationSchema } from '../../common/validation/schemas.js';

export const createDependencySchema = z
  .object({
    upstreamProjectId: z.uuid(),
    downstreamProjectId: z.uuid(),
    versionRange: z.string().trim().min(1).max(100).optional(),
    dependencyType: z
      .enum(['RUNTIME', 'DEVELOPMENT', 'PEER', 'BUILD'])
      .default('RUNTIME'),
  })
  .strict();
export type CreateDependencyDto = z.infer<typeof createDependencySchema>;

export const listDependenciesSchema = paginationSchema.extend({
  projectId: z.uuid().optional(),
  direction: z.enum(['upstream', 'downstream', 'both']).default('both'),
});
export type ListDependenciesDto = z.infer<typeof listDependenciesSchema>;

export const graphQuerySchema = z.object({
  rootProjectId: z.uuid().optional(),
  depth: z.coerce.number().int().min(1).max(10).default(3),
  direction: z.enum(['upstream', 'downstream', 'both']).default('both'),
});
export type GraphQueryDto = z.infer<typeof graphQuerySchema>;
