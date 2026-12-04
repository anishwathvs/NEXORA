import { Module } from '@nestjs/common';
import { DependenciesModule } from '../dependencies/dependencies.module.js';
import { EventsModule } from '../events/events.module.js';
import { ChainReactionController } from './chain-reaction.controller.js';
import { ChainReactionService } from './chain-reaction.service.js';
import { SimulationService } from './simulation.service.js';

/**
 * ChainReactionModule — propagation of confirmed migrations to further
 * downstream commitments, and the read-only What-If incident simulator.
 */
@Module({
  imports: [EventsModule, DependenciesModule],
  controllers: [ChainReactionController],
  providers: [ChainReactionService, SimulationService],
  exports: [ChainReactionService],
})
export class ChainReactionModule {}
