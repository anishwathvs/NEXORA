import { Controller, Get } from '@nestjs/common';
import { IdParam } from '../../common/validation/schemas.js';
import { RiskService } from './risk.service.js';

@Controller('projects')
export class RiskController {
  constructor(private readonly risk: RiskService) {}

  /** Dependency Risk Radar: explainable 0–100 score computed from live records. */
  @Get(':id/risk')
  assess(@IdParam() id: string) {
    return this.risk.assess(id);
  }
}
