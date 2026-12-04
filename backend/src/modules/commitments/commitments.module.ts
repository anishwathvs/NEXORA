import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module.js';
import { CommitmentsController } from './commitments.controller.js';
import { CommitmentsService } from './commitments.service.js';

/**
 * CommitmentsModule — WHEN / IF / THEN commitments, their validation and the
 * state machine every status change goes through.
 */
@Module({
  imports: [ProjectsModule],
  controllers: [CommitmentsController],
  providers: [CommitmentsService],
  exports: [CommitmentsService],
})
export class CommitmentsModule {}
