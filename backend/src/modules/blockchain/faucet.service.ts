import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { TEST_CHAIN_IDS } from '../../config/env.validation.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ChainClientService } from './chain-client.service.js';
import { toBaseUnits } from './chain-ids.js';
import { ChainTxSenderService } from './chain-tx-sender.service.js';

/**
 * Test-token faucet: mints MockERC20 to the caller's own signed-in wallet,
 * once per cooldown. Only on test chains, only with FAUCET_PRIVATE_KEY (the
 * MockERC20 owner; the contract itself refuses to deploy elsewhere).
 */
@Injectable()
export class FaucetService {
  constructor(
    private readonly chain: ChainClientService,
    private readonly sender: ChainTxSenderService,
    private readonly prisma: PrismaService,
  ) {}

  get available(): boolean {
    const s = this.chain.settings;
    return (
      s.enabled &&
      Boolean(s.faucetPrivateKey && s.testTokenAddress) &&
      TEST_CHAIN_IDS.includes(s.chainId)
    );
  }

  async request(user: AuthUser) {
    if (!this.available)
      throw new ConflictException(
        'The test-token faucet is not available on this server',
      );
    await this.chain.ensureHealthy();
    const { testTokenAddress, faucetAmount, faucetCooldownSeconds } =
      this.chain.settings;
    const token = this.chain.token(
      testTokenAddress!,
      this.chain.faucetSigner()!,
    );
    const decimals = await this.chain.tokenDecimals(testTokenAddress!);
    const amount = toBaseUnits(faucetAmount, decimals);
    const since = new Date(Date.now() - faucetCooldownSeconds * 1000);

    const result = await this.sender.send({
      kind: 'FAUCET',
      contract: token,
      fn: 'mint',
      args: [user.walletAddress, amount],
      links: { requestedById: user.id },
      // Serialises requests per user: the cooldown check and the new
      // record are written under a lock on the user's row.
      reserve: async (db) => {
        await db.$queryRaw`SELECT id FROM "User" WHERE id = ${user.id}::uuid FOR UPDATE`;
        const recent = await db.chainTransaction.findFirst({
          where: {
            kind: 'FAUCET',
            requestedById: user.id,
            status: { not: 'FAILED' },
            createdAt: { gt: since },
          },
          orderBy: { createdAt: 'desc' },
        });
        if (recent) {
          const next = new Date(
            recent.createdAt.getTime() + faucetCooldownSeconds * 1000,
          );
          throw new HttpException(
            `Test tokens were already sent to you; try again after ${next.toISOString()}`,
            HttpStatus.TOO_MANY_REQUESTS,
          );
        }
      },
    });
    if (!result.sent) throw new ConflictException(result.reason);
    return {
      txHash: result.txHash,
      chainTransactionId: result.chainTransactionId,
      to: user.walletAddress,
      token: testTokenAddress,
      amount: faucetAmount,
      status: 'SUBMITTED' as const,
    };
  }
}
