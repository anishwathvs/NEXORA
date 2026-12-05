import { Injectable, Logger } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service.js';
import { TEST_CHAIN_IDS } from '../../config/env.validation.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ExecutionsService } from '../executions/executions.service.js';
import { ChainClientService } from './chain-client.service.js';
import { uuidToBytes32 } from './chain-ids.js';
import { ChainTxSenderService } from './chain-tx-sender.service.js';
import { EventVerificationService } from './event-verification.service.js';
import { ReleaseSignaturesService } from './release-signatures.service.js';

export interface RelayerAction {
  commitmentId: string;
  action: 'trigger' | 'triggerByParent' | 'release' | 'expireMilestone';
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
 *   VERIFIED against their source. Never for MANUAL or unverified events,
 *   except a SIMULATED event when ALLOW_SIMULATED_ONCHAIN_TRIGGER is on (test
 *   chains only, never production): the event stays UNVERIFIED, the trigger is
 *   audited as simulated, and release still needs approver signatures.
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
        result.actions.push(...(await this.milestoneExpiries()));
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
      const simulated =
        verification.status === 'UNVERIFIED' &&
        (await this.simulatedTriggerAllowed(eventId));
      if (verification.status !== 'VERIFIED' && !simulated) {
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
      if (simulated && sent.sent) {
        await this.audit.record(this.prisma.client, {
          actorId: null,
          action: 'event.simulated_onchain_trigger',
          entityType: 'Commitment',
          entityId: c.id,
          metadata: { eventId, chainId: this.chain.chainId, txHash: sent.txHash },
        });
      }
      actions.push(
        sent.sent
          ? { commitmentId: c.id, action: 'trigger', txHash: sent.txHash }
          : { commitmentId: c.id, action: 'trigger', skipped: sent.reason },
      );
    }
    return actions;
  }

  /**
   * A SIMULATED event may start an on-chain settlement window only when the
   * operator opted in on a test chain (checked again here, not only at boot).
   */
  private async simulatedTriggerAllowed(eventId: string): Promise<boolean> {
    const s = this.chain.settings;
    if (!s.allowSimulatedTrigger) return false;
    if (process.env.NODE_ENV === 'production') return false;
    if (!TEST_CHAIN_IDS.includes(this.chain.chainId)) return false;
    const event = await this.prisma.client.event.findUnique({
      where: { id: eventId },
      select: { source: true },
    });
    return event?.source === 'SIMULATED';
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
      const wait = parent
        ? await this.parentBlocker(parent.id, child.onchainParentMilestone ?? 0)
        : 'The parent commitment is not linked';
      if (wait) {
        actions.push({
          commitmentId: child.id,
          action: 'triggerByParent',
          skipped: wait,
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
          a.milestoneIndex,
          a.migrationRef,
          a.deadline,
          a.signers,
          a.signatures,
        ],
        links: {
          commitmentId: execution.commitmentId,
          executionId: execution.id,
          milestoneIndex: execution.milestoneIndex,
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

  /**
   * Why a child cannot be triggered by its parent yet, or null. Mirrors
   * CommitmentRegistry.triggerByParent: parentMilestone 0 needs every parent
   * milestone released (the parent fully executed); k needs milestone k-1.
   * Only milestone states written by the listener from final logs count.
   */
  private async parentBlocker(
    parentId: string,
    parentMilestone: number,
  ): Promise<string | null> {
    const milestones = await this.prisma.client.milestone.findMany({
      where: { commitmentId: parentId },
      select: { index: true, status: true },
    });
    if (parentMilestone === 0) {
      const parent = await this.prisma.client.commitment.findUniqueOrThrow({
        where: { id: parentId },
        select: { onchainStatus: true, status: true },
      });
      if (parent.onchainStatus !== 'EXECUTED' || parent.status !== 'EXECUTED')
        return 'The parent commitment is not executed on-chain';
      if (!milestones.every((m) => m.status === 'RELEASED'))
        return 'The parent did not release every milestone';
      return null;
    }
    const m = milestones.find((x) => x.index === parentMilestone - 1);
    return m?.status === 'RELEASED'
      ? null
      : `The parent milestone ${parentMilestone} is not released on-chain`;
  }

  /**
   * Sends the permissionless CommitmentRegistry.expireMilestone for open
   * milestones whose on-chain deadline passed, so their unearned allocation
   * becomes refundable. The sender simulates first: a milestone the chain
   * still considers open is skipped, not sent.
   */
  private async milestoneExpiries(): Promise<RelayerAction[]> {
    const relayer = this.chain.relayerSigner()!;
    // The registry compares against block time, not this server's clock.
    const latest = await this.chain.withTimeout(
      this.chain.provider.getBlock('latest'),
    );
    if (!latest) return [];
    const lapsed = await this.prisma.client.milestone.findMany({
      where: {
        status: 'OPEN',
        deadlineAt: { lt: new Date(latest.timestamp * 1000) },
        commitment: {
          onchainChainId: this.chain.chainId,
          onchainStatus: 'TRIGGERED',
        },
      },
      include: { commitment: { select: { id: true, onchainId: true } } },
      take: 25,
    });
    const actions: RelayerAction[] = [];
    for (const m of lapsed) {
      const busy = await this.prisma.client.chainTransaction.count({
        where: {
          commitmentId: m.commitmentId,
          kind: 'EXPIRE_MILESTONE',
          milestoneIndex: m.index,
          status: { in: ['PENDING', 'SUBMITTED'] },
        },
      });
      if (busy > 0) continue;
      const sent = await this.sender.send({
        kind: 'EXPIRE_MILESTONE',
        contract: this.chain.registry(relayer),
        fn: 'expireMilestone',
        args: [m.commitment.onchainId, m.index],
        links: { commitmentId: m.commitmentId, milestoneIndex: m.index },
      });
      actions.push(
        sent.sent
          ? { commitmentId: m.commitmentId, action: 'expireMilestone', txHash: sent.txHash }
          : { commitmentId: m.commitmentId, action: 'expireMilestone', skipped: sent.reason },
      );
    }
    return actions;
  }
}
