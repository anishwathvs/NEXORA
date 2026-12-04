import { Module } from '@nestjs/common';
import { CommitmentsModule } from '../commitments/commitments.module.js';
import { DependenciesModule } from '../dependencies/dependencies.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { EventsController } from './events.controller.js';
import { EventsService } from './events.service.js';

/**
 * EventsModule — registration of upstream events with duplicate rejection,
 * and exactly-once processing that triggers eligible commitments.
 */
@Module({
  imports: [ProjectsModule, DependenciesModule, CommitmentsModule],
  controllers: [EventsController],
  providers: [EventsService],
  exports: [EventsService],
})
export class EventsModule {}
