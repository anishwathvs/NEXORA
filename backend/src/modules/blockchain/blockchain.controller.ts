import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { CurrentUser, Public, Roles } from '../../common/auth/decorators.js';
import { IdParam } from '../../common/validation/schemas.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { CommitmentsService } from '../commitments/commitments.service.js';
import { MigrationsService } from '../migrations/migrations.service.js';
import { ChainClientService } from './chain-client.service.js';
import { ChainListenerService } from './chain-listener.service.js';
import { EventVerificationService } from './event-verification.service.js';
import { FaucetService } from './faucet.service.js';
import { OnchainCommitmentsService } from './onchain-commitments.service.js';
import {
  RELEASE_DOMAIN_VERSION,
  ReleaseSignaturesService,
} from './release-signatures.service.js';

const signatureSchema = z
  .object({
    signature: z
      .string()
      .trim()
      .regex(
        /^0x[0-9a-fA-F]{130,1998}$/,
        'must be a 0x-prefixed hex signature',
      ),
  })
  .strict();

const registrationQuery = z.object({
  parentCommitmentId: z.uuid().optional(),
  /** 0: trigger on the parent's full execution; k: on its milestone k. */
  parentMilestone: z.coerce.number().int().min(0).max(10).default(0),
});

@Controller('chain')
export class BlockchainController {
  constructor(
    private readonly chain: ChainClientService,
    private readonly listener: ChainListenerService,
    private readonly faucet: FaucetService,
    private readonly onchain: OnchainCommitmentsService,
    private readonly signatures: ReleaseSignaturesService,
    private readonly verification: EventVerificationService,
    private readonly approvals: ApprovalsService,
    private readonly migrations: MigrationsService,
    private readonly commitments: CommitmentsService,
    private readonly prisma: PrismaService,
  ) {}

  /** Public network and contract information for wallets. No secrets. */
  @Public()
  @Get('config')
  async config() {
    const s = this.chain.settings;
    const token = s.testTokenAddress
      ? await this.prisma.client.contractDeployment
          .findUnique({
            where: { chainId_name: { chainId: s.chainId, name: 'MockERC20' } },
          })
          .then((d) =>
            d ? { address: d.address } : { address: s.testTokenAddress! },
          )
      : null;
    return {
      enabled: s.enabled,
      chainId: s.chainId,
      chainName:
        s.chainId === 80002
          ? 'Polygon Amoy'
          : s.chainId === 31337
            ? 'Hardhat (local)'
            : `Chain ${s.chainId}`,
      nativeCurrency:
        s.chainId === 80002
          ? { name: 'POL', symbol: 'POL', decimals: 18 }
          : { name: 'Ether', symbol: 'ETH', decimals: 18 },
      publicRpcUrl: s.publicRpcUrl ?? null,
      explorerUrl: s.explorerUrl ?? null,
      contracts: s.enabled
        ? {
            CommitmentRegistry: s.registryAddress,
            EscrowManager: s.escrowAddress,
          }
        : null,
      testToken: token,
      eip712: s.enabled
        ? {
            name: 'NEXORA Escrow',
            version: RELEASE_DOMAIN_VERSION,
            chainId: s.chainId,
            verifyingContract: s.escrowAddress,
          }
        : null,
      finality: s.finality,
      faucet: {
        available: this.faucet.available,
        amount: s.faucetAmount,
        cooldownSeconds: s.faucetCooldownSeconds,
      },
    };
  }

  /** Listener health, cursor and recent rejections. */
  @Get('status')
  async status() {
    const health = this.chain.getHealth();
    const db = this.prisma.client;
    const [cursor, counts, rejected, openTransactions] = await Promise.all([
      this.chain.enabled ? this.listener.cursor() : Promise.resolve(null),
      db.processedLog.groupBy({
        by: ['outcome'],
        where: { chainId: this.chain.chainId },
        _count: { _all: true },
      }),
      db.processedLog.findMany({
        where: { chainId: this.chain.chainId, outcome: 'REJECTED' },
        orderBy: { processedAt: 'desc' },
        take: 10,
      }),
      db.chainTransaction.count({
        where: {
          chainId: this.chain.chainId,
          status: { in: ['PENDING', 'SUBMITTED'] },
        },
      }),
    ]);
    return {
      health,
      lastProcessedBlock: cursor,
      processedLogs: Object.fromEntries(
        counts.map((c) => [c.outcome, c._count._all]),
      ),
      recentRejections: rejected,
      openTransactions,
    };
  }

  /** Re-runs network and contract verification (operators). */
  @Roles('ADMIN')
  @Post('status/verify')
  @HttpCode(200)
  verify() {
    return this.chain.verify();
  }

  /**
   * Mints test tokens to the caller's own wallet (test chains only), once per
   * FAUCET_COOLDOWN_SECONDS per user.
   */
  @Post('faucet')
  @HttpCode(202)
  requestTestTokens(@CurrentUser() user: AuthUser) {
    return this.faucet.request(user);
  }

  /** register() parameters for the sponsor's wallet. */
  @Get('commitments/:id/registration')
  registration(
    @CurrentUser() user: AuthUser,
    @IdParam() id: string,
    @Query({ schema: registrationQuery })
    query: z.infer<typeof registrationQuery>,
  ) {
    return this.onchain.registrationParams(
      id,
      user,
      query.parentCommitmentId,
      query.parentMilestone,
    );
  }

  @Get('commitments/:id/activity')
  activity(@IdParam() id: string) {
    return this.onchain.activity(id);
  }

  /** Typed data an approver signs for this migration's release. */
  @Get('migrations/:id/release-approval')
  async releaseApproval(@CurrentUser() user: AuthUser, @IdParam() id: string) {
    const migration = await this.migrations.getRaw(id);
    const commitment = await this.commitments.getRaw(migration.commitmentId);
    const typedData = await this.signatures.typedData(commitment, id);
    const registered = commitment.onchainApprovers.includes(
      user.walletAddress.toLowerCase(),
    );
    const existing = await this.prisma.client.releaseSignature.findUnique({
      where: {
        migrationPrId_signer: {
          migrationPrId: id,
          signer: user.walletAddress.toLowerCase(),
        },
      },
      select: { createdAt: true },
    });
    return {
      typedData,
      isRegisteredApprover: registered,
      signedAt: existing?.createdAt ?? null,
    };
  }

  /**
   * Adds a release signature for an approval already recorded (e.g. given
   * before the commitment was registered on-chain).
   */
  @Post('migrations/:id/release-signature')
  addReleaseSignature(
    @CurrentUser() user: AuthUser,
    @IdParam() id: string,
    @Body({ schema: signatureSchema }) body: z.infer<typeof signatureSchema>,
  ) {
    return this.approvals.addReleaseSignature(id, body.signature, user);
  }

  /** Signatures and arguments to submit EscrowManager.release from any wallet. */
  @Get('executions/:id/release-package')
  releasePackage(@IdParam() id: string) {
    return this.signatures.releasePackage(id);
  }

  /** Checks an event against its source (GitHub or the chain). Idempotent. */
  @Post('events/:id/verify')
  @HttpCode(200)
  verifyEvent(@IdParam() id: string) {
    return this.verification.ensureVerified(id);
  }
}
