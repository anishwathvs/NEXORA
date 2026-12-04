import { Controller, Get } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { CurrentUser } from '../../common/auth/decorators.js';
import { OverviewService } from './overview.service.js';

@Controller('overview')
export class OverviewController {
  constructor(private readonly overview: OverviewService) {}

  /** Dashboard counts computed from stored records. */
  @Get()
  get(@CurrentUser() user: AuthUser) {
    return this.overview.get(user);
  }
}
