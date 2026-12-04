import { Module } from '@nestjs/common';
import { BlockchainModule } from '../blockchain/blockchain.module.js';
import { EventsModule } from '../events/events.module.js';
import { GithubIntegrationModule } from '../github-integration/github-integration.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { EventAdapterController } from './event-adapter.controller.js';
import { EventAdapterService } from './event-adapter.service.js';

/**
 * EventAdapterModule — signed GitHub webhooks (releases, repository
 * advisories) → NEXORA events → the commitment engine.
 */
@Module({
  imports: [
    EventsModule,
    BlockchainModule,
    GithubIntegrationModule,
    ProjectsModule,
  ],
  controllers: [EventAdapterController],
  providers: [EventAdapterService],
})
export class EventAdapterModule {}
