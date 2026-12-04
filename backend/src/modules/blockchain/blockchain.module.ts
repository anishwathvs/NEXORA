import { Module } from '@nestjs/common';

/**
 * BlockchainModule — Ethers.js provider and contract bindings for Polygon Amoy.
 *
 * Not implemented yet (contracts are not deployed). When added, it will call
 * the existing integration hooks: EscrowService.confirmRecord and
 * ExecutionsService.markSubmitted / markConfirmed / markFailed.
 */
@Module({})
export class BlockchainModule {}
