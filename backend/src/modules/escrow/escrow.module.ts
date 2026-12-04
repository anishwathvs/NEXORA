import { Module } from '@nestjs/common';
import { CommitmentsModule } from '../commitments/commitments.module.js';
import { EscrowController } from './escrow.controller.js';
import { EscrowService } from './escrow.service.js';

/**
 * EscrowModule — off-chain ledger of escrow deposits, releases and refunds,
 * and commitment funding status. On-chain verification is a later phase.
 */
@Module({
  imports: [CommitmentsModule],
  controllers: [EscrowController],
  providers: [EscrowService],
  exports: [EscrowService],
})
export class EscrowModule {}
