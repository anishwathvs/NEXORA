import { Controller, Get } from '@nestjs/common';
import { IdParam } from '../../common/validation/schemas.js';
import { JourneyService } from './journey.service.js';

@Controller('commitments')
export class JourneyController {
  constructor(private readonly journey: JourneyService) {}

  /** The chain of consequences this commitment belongs to (read-only). */
  @Get(':id/journey')
  get(@IdParam() id: string) {
    return this.journey.forCommitment(id);
  }
}
