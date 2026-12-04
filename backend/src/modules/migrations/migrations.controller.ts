import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { CurrentUser } from '../../common/auth/decorators.js';
import { IdParam, paginationSchema } from '../../common/validation/schemas.js';
import { MigrationsService } from './migrations.service.js';

const submitSchema = z
  .object({
    prUrl: z.string().trim().max(300),
    title: z.string().trim().min(1).max(300).optional(),
    notes: z.string().trim().max(2000).optional(),
    /** The milestone this PR completes; default: the first open milestone. */
    milestoneIndex: z.number().int().min(0).max(9).optional(),
  })
  .strict();

const listSchema = paginationSchema.extend({
  commitmentId: z.uuid().optional(),
  projectId: z.uuid().optional(),
  reviewStatus: z
    .enum(['PENDING_REVIEW', 'CHANGES_REQUESTED', 'APPROVED', 'REJECTED'])
    .optional(),
  /** Submissions the caller may review now (backend reviewer rules). */
  reviewable: z.enum(['true', 'false']).transform((v) => v === 'true').default(false),
  /** Submissions by the caller or for projects the caller maintains. */
  mine: z.enum(['true', 'false']).transform((v) => v === 'true').default(false),
});

@Controller()
export class MigrationsController {
  constructor(private readonly migrations: MigrationsService) {}

  /** Submit a migration PR for a triggered commitment (downstream maintainers). */
  @Post('commitments/:id/migrations')
  submit(
    @CurrentUser() user: AuthUser,
    @IdParam() id: string,
    @Body({ schema: submitSchema }) body: z.infer<typeof submitSchema>,
  ) {
    return this.migrations.submit(id, body, user);
  }

  @Get('migrations')
  list(
    @Query({ schema: listSchema }) query: z.infer<typeof listSchema>,
    @CurrentUser() user: AuthUser,
  ) {
    return this.migrations.list(query, user);
  }

  @Get('migrations/:id')
  get(@IdParam() id: string) {
    return this.migrations.get(id);
  }

  @Post('migrations/:id/refresh-metadata')
  @HttpCode(200)
  refresh(@CurrentUser() user: AuthUser, @IdParam() id: string) {
    return this.migrations.refreshMetadata(id, user);
  }
}
