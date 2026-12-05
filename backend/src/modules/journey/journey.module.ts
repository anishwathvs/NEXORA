import { Module } from '@nestjs/common';
import { EscrowModule } from '../escrow/escrow.module.js';
import { JourneyController } from './journey.controller.js';
import { JourneyService } from './journey.service.js';

/** JourneyModule — read-only view of a chain of consequences, from persisted records. */
@Module({
  imports: [EscrowModule],
  controllers: [JourneyController],
  providers: [JourneyService],
})
export class JourneyModule {}
