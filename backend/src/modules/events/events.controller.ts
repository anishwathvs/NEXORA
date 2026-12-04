import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { CurrentUser } from '../../common/auth/decorators.js';
import { IdParam } from '../../common/validation/schemas.js';
import {
  listEventsSchema,
  registerEventSchema,
  type ListEventsDto,
  type RegisterEventDto,
} from './events.dto.js';
import { EventsService } from './events.service.js';

@Controller('events')
export class EventsController {
  constructor(private readonly events: EventsService) {}

  /** Register an upstream event (maintainers of the event's project). Duplicates → 409. */
  @Post()
  register(
    @CurrentUser() user: AuthUser,
    @Body({ schema: registerEventSchema }) body: RegisterEventDto,
  ) {
    return this.events.register(body, user);
  }

  @Get()
  list(@Query({ schema: listEventsSchema }) query: ListEventsDto) {
    return this.events.list(query);
  }

  @Get(':id')
  get(@IdParam() id: string) {
    return this.events.get(id);
  }

  /** Match the event to affected dependencies and trigger eligible commitments. Runs once. */
  @Post(':id/process')
  @HttpCode(200)
  process(@CurrentUser() user: AuthUser, @IdParam() id: string) {
    return this.events.process(id, user);
  }
}
