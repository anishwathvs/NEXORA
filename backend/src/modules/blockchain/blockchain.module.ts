import { Module } from '@nestjs/common';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { CommitmentsModule } from '../commitments/commitments.module.js';
import { EscrowModule } from '../escrow/escrow.module.js';
import { ExecutionsModule } from '../executions/executions.module.js';
import { GithubIntegrationModule } from '../github-integration/github-integration.module.js';
import { MigrationsModule } from '../migrations/migrations.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { BlockchainController } from './blockchain.controller.js';
import { ChainCoreModule } from './chain-core.module.js';
import { ChainEventHandlersService } from './chain-event-handlers.service.js';
import { ChainListenerService } from './chain-listener.service.js';
import { ChainRelayerService } from './chain-relayer.service.js';
import { ChainSchedulerService } from './chain-scheduler.service.js';
import { ChainTxSenderService } from './chain-tx-sender.service.js';
import { EventVerificationService } from './event-verification.service.js';
import { FaucetService } from './faucet.service.js';
import { OnchainCommitmentsService } from './onchain-commitments.service.js';
import { RegistrationVerifierService } from './registration-verifier.service.js';

/**
 * BlockchainModule — reads CommitmentRegistry / EscrowManager events from
 * final blocks and applies them through the domain hooks (EscrowService,
 * ExecutionsService, ChainReactionService), and sends the backend's own
 * transactions (oracle trigger, chain-reaction trigger, relayed release,
 * test-token faucet). See docs/blockchain-integration.md.
 */
@Module({
  imports: [
    ChainCoreModule,
    CommitmentsModule,
    EscrowModule,
    ExecutionsModule,
    ProjectsModule,
    MigrationsModule,
    ApprovalsModule,
    GithubIntegrationModule,
  ],
  controllers: [BlockchainController],
  providers: [
    ChainEventHandlersService,
    ChainListenerService,
    ChainRelayerService,
    ChainSchedulerService,
    ChainTxSenderService,
    EventVerificationService,
    FaucetService,
    OnchainCommitmentsService,
    RegistrationVerifierService,
  ],
  exports: [ChainListenerService, ChainRelayerService, EventVerificationService],
})
export class BlockchainModule {}
