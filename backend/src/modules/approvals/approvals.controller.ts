import { Body, Controller, Get, Post } from '@nestjs/common';
import { z } from 'zod';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { CurrentUser } from '../../common/auth/decorators.js';
import { IdParam } from '../../common/validation/schemas.js';
import { ApprovalsService } from './approvals.service.js';

const reviewSchema = z
  .object({
    decision: z.enum(['APPROVE', 'REQUEST_CHANGES', 'REJECT']),
    comment: z.string().trim().min(1).max(2000).optional(),
    releaseSignature: z
      .string()
      .trim()
      .regex(/^0x[0-9a-fA-F]{130,1998}$/, 'must be a 0x-prefixed hex signature')
      .optional(),
  })
  .strict();

@Controller('migrations/:id/approvals')
export class ApprovalsController {
  constructor(private readonly approvals: ApprovalsService) {}

  /** Review a migration PR (authorised upstream/sponsor maintainers only). */
  @Post()
  review(
    @CurrentUser() user: AuthUser,
    @IdParam() id: string,
    @Body({ schema: reviewSchema }) body: z.infer<typeof reviewSchema>,
  ) {
    return this.approvals.review(id, body, user);
  }

  /** Whether the caller may review this migration now, and why not. */
  @Get('eligibility')
  eligibility(@CurrentUser() user: AuthUser, @IdParam() id: string) {
    return this.approvals.eligibility(id, user);
  }

  @Get()
  list(@IdParam() id: string) {
    return this.approvals.list(id);
  }
}
