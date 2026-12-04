import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { IdParam } from '../../common/validation/schemas.js';
import { RiskService } from './risk.service.js';

const batchSchema = z
  .object({
    ids: z
      .string()
      .transform((s) => [...new Set(s.split(',').map((id) => id.trim()).filter(Boolean))])
      .pipe(z.array(z.uuid()).min(1).max(50)),
  })
  .strict();

@Controller()
export class RiskController {
  constructor(private readonly risk: RiskService) {}

  /**
   * Scores for several projects at once (for graph and list views). Each
   * entry is the same backend assessment as the single-project endpoint,
   * reduced to score and level.
   */
  @Get('risk/projects')
  batch(@Query({ schema: batchSchema }) query: z.infer<typeof batchSchema>) {
    return this.risk.assessMany(query.ids);
  }

  /** Dependency Risk Radar: explainable 0–100 score computed from live records. */
  @Get('projects/:id/risk')
  assess(@IdParam() id: string) {
    return this.risk.assess(id);
  }
}
