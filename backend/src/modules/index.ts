import { AuthenticationModule } from './authentication/authentication.module.js';
import { UsersModule } from './users/users.module.js';
import { ProjectsModule } from './projects/projects.module.js';
import { DependenciesModule } from './dependencies/dependencies.module.js';
import { CommitmentsModule } from './commitments/commitments.module.js';
import { EscrowModule } from './escrow/escrow.module.js';
import { EventsModule } from './events/events.module.js';
import { GithubIntegrationModule } from './github-integration/github-integration.module.js';
import { MigrationsModule } from './migrations/migrations.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { ApprovalsModule } from './approvals/approvals.module.js';
import { ExecutionsModule } from './executions/executions.module.js';
import { BlockchainModule } from './blockchain/blockchain.module.js';
import { OverviewModule } from './overview/overview.module.js';
import { ChainReactionModule } from './chain-reaction/chain-reaction.module.js';
import { EventAdapterModule } from './event-adapter/event-adapter.module.js';
import { JourneyModule } from './journey/journey.module.js';

/**
 * Domain modules of the NEXORA API, registered in AppModule.
 * Each module owns one bounded context; cross-module access goes through
 * exported providers, never through another module's internals.
 */
export const FEATURE_MODULES = [
  AuthenticationModule,
  UsersModule,
  ProjectsModule,
  DependenciesModule,
  CommitmentsModule,
  EscrowModule,
  EventsModule,
  EventAdapterModule,
  GithubIntegrationModule,
  MigrationsModule,
  ApprovalsModule,
  ExecutionsModule,
  BlockchainModule,
  ChainReactionModule,
  JourneyModule,
  NotificationsModule,
  OverviewModule,
];
