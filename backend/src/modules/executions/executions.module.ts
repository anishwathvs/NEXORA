import { Module } from '@nestjs/common';
import { ChainReactionModule } from '../chain-reaction/chain-reaction.module.js';
import { CommitmentsModule } from '../commitments/commitments.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { ExecutionsController } from './executions.controller.js';
import { ExecutionsService } from './executions.service.js';

/** ExecutionsModule — execution history and on-chain settlement hooks. */
@Module({
  imports: [CommitmentsModule, ChainReactionModule, ProjectsModule],
  controllers: [ExecutionsController],
  providers: [ExecutionsService],
  exports: [ExecutionsService],
})
export class ExecutionsModule {}
