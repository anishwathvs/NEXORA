import { Injectable, Logger } from '@nestjs/common';
import type { Contract, Signer } from 'ethers';
import type { ChainTransactionKind } from '../../generated/prisma/client.js';
import { AuditService, type Db } from '../../common/audit/audit.service.js';
import { isUniqueViolation } from '../../common/http/prisma-exception.filter.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ChainClientService } from './chain-client.service.js';
import { lower } from './chain-ids.js';

export interface SendRequest {
  kind: ChainTransactionKind;
  contract: Contract;
  fn: string;
  args: unknown[];
  links: {
    commitmentId?: string;
    executionId?: string;
    eventId?: string;
    requestedById?: string;
    milestoneIndex?: number;
  };
  /** Record the PENDING row inside the caller's transaction (faucet cooldown). */
  reserve?: (db: Db) => Promise<void>;
}

export type SendResult =
  | { sent: true; txHash: string; chainTransactionId: string }
  | { sent: false; reason: string };

/**
 * Sends the backend's own transactions. Each one is simulated first
 * (staticCall), recorded as a ChainTransaction before broadcast, and tracked
 * to a final receipt by the relayer. The partial unique index on
 * ChainTransaction(commitmentId, kind, milestoneIndex) makes a second live
 * trigger, or release of the same milestone, impossible, even across processes.
 */
@Injectable()
export class ChainTxSenderService {
  private readonly logger = new Logger(ChainTxSenderService.name);

  constructor(
    private readonly chain: ChainClientService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async send(request: SendRequest): Promise<SendResult> {
    const { contract, fn, args, kind, links } = request;
    const from = lower(
      await (contract.runner as unknown as Signer).getAddress(),
    );
    const to = lower(await contract.getAddress());

    try {
      await this.chain.withTimeout(
        contract.getFunction(fn).staticCall(...args),
      );
    } catch (error) {
      return {
        sent: false,
        reason: `Simulation reverted: ${this.chain.describe(error)}`,
      };
    }

    let recordId: string;
    try {
      recordId = await this.prisma.client.$transaction(async (tx) => {
        await request.reserve?.(tx);
        const row = await tx.chainTransaction.create({
          data: {
            chainId: this.chain.chainId,
            kind,
            status: 'PENDING',
            fromAddress: from,
            toAddress: to,
            ...links,
          },
        });
        return row.id;
      });
    } catch (error) {
      if (isUniqueViolation(error))
        return {
          sent: false,
          reason: `A ${kind} transaction is already in flight for this commitment`,
        };
      throw error;
    }

    try {
      const tx = await this.chain.withTimeout(
        contract.getFunction(fn)(...args),
      );
      const txHash = lower(tx.hash as string);
      await this.prisma.client.$transaction(async (db) => {
        await db.chainTransaction.update({
          where: { id: recordId },
          data: { status: 'SUBMITTED', txHash, submittedAt: new Date() },
        });
        await this.audit.record(db, {
          actorId: links.requestedById ?? null,
          action: `chain_tx.${kind.toLowerCase()}_submitted`,
          entityType: 'ChainTransaction',
          entityId: recordId,
          metadata: { txHash, from, to, fn, ...links },
        });
      });
      this.logger.log(`${kind} ${fn} submitted: ${txHash}`);
      return { sent: true, txHash, chainTransactionId: recordId };
    } catch (error) {
      const reason = `Broadcast failed: ${this.chain.describe(error)}`;
      await this.fail(recordId, reason);
      return { sent: false, reason };
    }
  }

  async fail(id: string, reason: string) {
    await this.prisma.client.$transaction(async (db) => {
      const updated = await db.chainTransaction.updateMany({
        where: { id, status: { in: ['PENDING', 'SUBMITTED'] } },
        data: { status: 'FAILED', error: reason.slice(0, 1000) },
      });
      if (updated.count === 1)
        await this.audit.record(db, {
          actorId: null,
          action: 'chain_tx.failed',
          entityType: 'ChainTransaction',
          entityId: id,
          metadata: { reason: reason.slice(0, 500) },
        });
    });
  }
}
