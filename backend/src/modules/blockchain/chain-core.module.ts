import { Module } from '@nestjs/common';
import { ChainClientService } from './chain-client.service.js';
import { ReleaseSignaturesService } from './release-signatures.service.js';

/**
 * Chain access with no domain dependencies: the verified provider/contracts
 * and EIP-712 release signatures. Imported by ApprovalsModule (signatures are
 * required to approve a commitment registered on-chain) and BlockchainModule.
 */
@Module({
  providers: [ChainClientService, ReleaseSignaturesService],
  exports: [ChainClientService, ReleaseSignaturesService],
})
export class ChainCoreModule {}
