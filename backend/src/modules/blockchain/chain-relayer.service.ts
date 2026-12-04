import { Injectable, Logger } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ExecutionsService } from '../executions/executions.service.js';
import { ChainClientService } from './chain-client.service.js';
import { uuidToBytes32 } from './chain-ids.js';
import { ChainTxSenderService } from './chain-tx-sender.service.js';
import { EventVerificationService } from './event-verification.service.js';
import { ReleaseSignaturesService } from './release-signatures.service.js';

export interface RelayerAction {
  commitmentId: string;
  action: 'trigger' | 'triggerByParent' | 'release';
  txHash?: string;
  skipped?: string;
}

export interface RelayerResult {
  confirmed: number;
  failed: number;
  actions: RelayerAction[];
}

const DROPPED_AFTER_MS = 30 * 60_000;
const UNBROADCAST_AFTER_MS = 5 * 60_000;

/**
 * Event oracle and relayer.
 *
 * - `trigger` (oracle key, TRIGGER_ROLE): only for a linked commitment that is
 *   ACTIVE on-chain and was triggered off-chain by an event whose facts were
 *   VERIFIED against their source. Never for MANUAL or unverified events.
 * - `triggerByParent` (relayer key, no authority): the on-chain Chain Reaction
 *   for a child commitment whose registered parent is EXECUTED on-chain and
 *   which the off-chain Chain Reaction Engine found eligible.
 * - `release` (relayer key): when registered approvers' EIP-712 signatures
 *   reach the quorum and the escrow is fully funded.
 *
 * Every transaction is simulated, recorded, and then followed to a final
 * receipt; the listener independently verifies the resulting events.
 */
@Injectable()
export class ChainRelayerService {
  private readonly logger = new Logger(ChainRelayerService.name);
  private running = false;

  constructor(
    private readonly chain: ChainClientService,
    private readonly prisma: PrismaService,
    private readonly sender: ChainTxSenderService,
    private readonly verification: EventVerificationService,
    private readonly signatures: ReleaseSignaturesService,
    private readonly executions: ExecutionsService,
    private readonly audit: AuditService,
  ) {}

  async tick(): Promise<RelayerResult | null> {
    if (this.running) return null;
    this.running = true;
    try {
      await this.chain.ensureHealthy();
      const result: RelayerResult = { confirmed: 0, failed: 0, actions: [] };
      await this.reconcile(result);
      if (this.chain.oracleSigner())
        result.actions.push(...(await this.oracleTriggers()));
      if (this.chain.relayerSigner()) {
        result.actions.push(...(await this.chainReactions()));
        result.actions.push(...(await this.releases()));
      }
      return result;
    } finally {
      this.running = false;
    }
  }

  /** Follows submitted transactions to a final receipt. */
  async reconcile(
    result: RelayerResult = { confirmed: 0, failed: 0, actions: [] },
  ) {
    const safeBlock = await this.chain.safeBlockNumber();
    const open = await this.prisma.client.chainTransaction.findMany({
      where: {
        chainId: this.chain.chainId,
        status: { in: ['PENDING', 'SUBMITTED'] },
      },
      orderBy: { createdAt: 'asc' },
      take: 100,
    });
    for (const row of open) {
      const age = Date.now() - (row.submittedAt ?? row.createdAt).getTime();
      if (row.status === 'PENDING' || !row.txHash) {
        if (age > UNBROADCAST_AFTER_MS) {
          await this.sender.fail(row.id, 'Never broadcast');
          result.failed += 1;
        }
        continue;
      }
      const receipt = await this.chain.withTimeout(
        this.chain.provider.getTransactionReceipt(row.txHash),
      );
      if (!receipt) {
        const known = await this.chain.withTimeout(
          this.chain.provider.getTransaction(row.txHash),
        );
        if (!known && age > DROPPED_AFTER_MS) {
          await this.sender.fail(row.id, 'Dropped from the mempool');
          result.failed += 1;
        }
        continue;
      }
      if (receipt.blockNumber > safeBlock) continue; // not final yet
      if (receipt.status === 1) {
        await this.prisma.client.$transaction(async (db) => {
          const updated = await db.chainTransaction.updateMany({
            where: { id: row.id, status: 'SUBMITTED' },
            data: {
              status: 'CONFIRMED',
              blockNumber: BigInt(receipt.blockNumber),
              confirmedAt: new Date(),
            },
          });
          if (updated.count === 1)
            await this.audit.record(db, {
              actorId: null,
              action: `chain_tx.${row.kind.toLowerCase()}_confirmed`,
              entityType: 'ChainTransaction',
              entityId: row.id,
              metadata: {
                txHash: row.txHash,
                blockNumber: receipt.blockNumber,
              },
            });
        });
        result.confirmed += 1;
      } else {
        await this.sender.fail(row.id, 'Transaction reverted');
        result.failed += 1;
        if (row.kind === 'RELEASE' && row.executionId) {
          const execution = await this.prisma.client.execution.findUnique({
            where: { id: row.executionId },
          });
          // Only when this transaction is still the execution's; another
          // submitter may have settled it meanwhile.
          if (
            execution?.status === 'SUBMITTED' &&
            execution.txHash === row.txHash
          ) {
            await this.executions.markFailed(
              execution.id,
              `Release transaction ${row.txHash} reverted`,
            );
          }
        }
      }
    }
    return result;
  }

  private async oracleTriggers(): Promise<RelayerAction[]> {
    const oracle = this.chain.oracleSigner()!;
    const candidates = await this.prisma.client.commitment.findMany({
      where: {
        onchainChainId: this.chain.chainId,
        onchainStatus: 'ACTIVE',
        onchainParentId: null,
        status: { in: ['TRIGGERED', 'MIGRATION_SUBMITTED'] },
        triggeredByEventId: { not: null },
      },
      take: 25,
    });
    const actions: RelayerAction[] = [];
    for (const c of candidates) {
      const eventId = c.triggeredByEventId!;
      const verification = await this.verification.ensureVerified(eventId);
      if (verification.status !== 'VERIFIED') {
        actions.push({
          commitmentId: c.id,
          action: 'trigger',
          skipped: `Event ${eventId} is ${verification.status}: ${verification.detail ?? ''}`,
        });
        continue;
      }
      const sent = await this.sender.send({
        kind: 'TRIGGER',
        contract: this.chain.registry(oracle),
        fn: 'trigger',
        args: [c.onchainId, uuidToBytes32(eventId)],
        links: { commitmentId: c.id, eventId },
      });
      actions.push(
        sent.sent
          ? { commitmentId: c.id, action: 'trigger', txHash: sent.txHash }
          : { commitmentId: c.id, action: 'trigger', skipped: sent.reason },
      );
    }
    return actions;
  }

  /**
   * On-chain Chain Reaction. Cycles are impossible: a registration's parent
   * must already exist, so parent ids are always lower than child ids; and a
   * child can leave ACTIVE only once.
   */
  private async chainReactions(): Promise<RelayerAction[]> {
    const relayer = this.chain.relayerSigner()!;
    const children = await this.prisma.client.commitment.findMany({
      where: {
        onchainChainId: this.chain.chainId,
        onchainStatus: 'ACTIVE',
        onchainParentId: { not: null },
        status: 'TRIGGERED',
        triggeredByEventId: { not: null },
      },
      take: 25,
    });
    const actions: RelayerAction[] = [];
    for (const child of children) {
      const parent = await this.prisma.client.commitment.findUnique({
        where: {
          onchainChainId_onchainId: {
            onchainChainId: this.chain.chainId,
            onchainId: child.onchainParentId!,
          },
        },
      });
      if (
        parent?.onchainStatus !== 'EXECUTED' ||
        parent.status !== 'EXECUTED'
      ) {
        actions.push({
          commitmentId: child.id,
          action: 'triggerByParent',
          skipped: 'The parent commitment is not executed on-chain',
        });
        continue;
      }
      const verification = await this.verification.ensureVerified(
        child.triggeredByEventId!,
      );
      if (verification.status !== 'VERIFIED') {
        actions.push({
          commitmentId: child.id,
          action: 'triggerByParent',
          skipped: `Triggering event is ${verification.status}`,
        });
        continue;
      }
      const sent = await this.sender.send({
        kind: 'TRIGGER_BY_PARENT',
        contract: this.chain.registry(relayer),
        fn: 'triggerByParent',
        args: [child.onchainId],
        links: { commitmentId: child.id, eventId: child.triggeredByEventId! },
      });
      actions.push(
        sent.sent
          ? {
              commitmentId: child.id,
              action: 'triggerByParent',
              txHash: sent.txHash,
            }
          : {
              commitmentId: child.id,
              action: 'triggerByParent',
              skipped: sent.reason,
            },
      );
    }
    return actions;
  }

  private async releases(): Promise<RelayerAction[]> {
    const relayer = this.chain.relayerSigner()!;
    const pending = await this.prisma.client.execution.findMany({
      where: {
        status: 'PENDING',
        commitment: {
          onchainChainId: this.chain.chainId,
          onchainStatus: 'TRIGGERED',
          status: 'APPROVED',
          fundingStatus: 'FUNDED',
        },
      },
      take: 25,
    });
    const actions: RelayerAction[] = [];
    for (const execution of pending) {
      const pkg = await this.signatures.releasePackage(execution.id);
      if (!pkg.ready || !pkg.call) {
        actions.push({
          commitmentId: execution.commitmentId,
          action: 'release',
          skipped: pkg.blockers.join('; '),
        });
        continue;
      }
      const a = pkg.call.args;
      const sent = await this.sender.send({
        kind: 'RELEASE',
        contract: this.chain.escrow(relayer),
        fn: 'release',
        args: [
          a.commitmentId,
          a.migrationRef,
          a.deadline,
          a.signers,
          a.signatures,
        ],
        links: {
          commitmentId: execution.commitmentId,
          executionId: execution.id,
        },
      });
      if (!sent.sent) {
        actions.push({
          commitmentId: execution.commitmentId,
          action: 'release',
          skipped: sent.reason,
        });
        continue;
      }
      try {
        await this.executions.markSubmitted(execution.id, sent.txHash);
      } catch (error) {
        // The listener may already have settled it from a faster submission.
        this.logger.warn(
          `markSubmitted(${execution.id}) skipped: ${this.chain.describe(error)}`,
        );
      }
      actions.push({
        commitmentId: execution.commitmentId,
        action: 'release',
        txHash: sent.txHash,
      });
    }
    return actions;
  }
}
