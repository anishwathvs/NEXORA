import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { z } from 'zod';
import {
  eventTypeSchema,
  severitySchema,
} from '../commitments/commitments.dto.js';
import { SimulationService } from './simulation.service.js';

const incidentSchema = z
  .object({
    projectId: z.uuid(),
    eventType: eventTypeSchema,
    severity: severitySchema,
    version: z.string().trim().min(1).max(64).optional(),
    previousVersion: z.string().trim().min(1).max(64).optional(),
    maxDepth: z.number().int().min(1).max(10).default(5),
    includeCascade: z.boolean().default(true),
  })
  .strict();

@Controller('simulations')
export class ChainReactionController {
  constructor(private readonly simulations: SimulationService) {}

  /** What-If Simulator: affected projects, eligible commitments and funding gaps. Read-only. */
  @Post('incidents')
  @HttpCode(200)
  simulate(
    @Body({ schema: incidentSchema }) body: z.infer<typeof incidentSchema>,
  ) {
    return this.simulations.simulateIncident(body);
  }
}
