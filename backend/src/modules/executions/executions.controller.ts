import { Controller, Get, Post, Query } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { CurrentUser } from '../../common/auth/decorators.js';
import { z } from 'zod';
import { IdParam, paginationSchema } from '../../common/validation/schemas.js';
import { ExecutionsService } from './executions.service.js';

const listSchema = paginationSchema.extend({
  commitmentId: z.uuid().optional(),
  projectId: z.uuid().optional(),
  status: z.enum(['PENDING', 'SUBMITTED', 'CONFIRMED', 'FAILED']).optional(),
});

@Controller('executions')
export class ExecutionsController {
  constructor(private readonly executions: ExecutionsService) {}

  /** Execution history, newest first. */
  @Get()
  list(@Query({ schema: listSchema }) query: z.infer<typeof listSchema>) {
    return this.executions.list(query);
  }

  @Get(':id')
  get(@IdParam() id: string) {
    return this.executions.get(id);
  }

  /** New release attempt after a FAILED one (upstream or sponsor maintainers). */
  @Post(':id/retry')
  retry(@CurrentUser() user: AuthUser, @IdParam() id: string) {
    return this.executions.retry(id, user);
  }
}
