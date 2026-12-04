import { Injectable, Logger } from '@nestjs/common';
import type { Log, LogDescription, TransactionReceipt } from 'ethers';
import {
  Prisma,
  type Commitment,
  type OnchainCommitmentStatus,
  type ProcessedLogOutcome,
} from '../../generated/prisma/client.js';
import { AuditService, type Db } from '../../common/audit/audit.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { CommitmentsService } from '../commitments/commitments.service.js';
import { EscrowService } from '../escrow/escrow.service.js';
import { ExecutionsService } from '../executions/executions.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { ProjectAccessService } from '../projects/project-access.service.js';
import { ChainClientService } from './chain-client.service.js';
import {
  bytes32ToUuid,
  fromBaseUnits,
  lower,
  toBaseUnits,
} from './chain-ids.js';
import { RegistrationVerifierService } from './registration-verifier.service.js';

export interface LogContext {
  log: Log;
  event: LogDescription;
  receipt: TransactionReceipt;
  txHash: string;
  logIndex: number;
  blockNumber: number;
  /** Parses another log of the same receipt (for multi-log checks). */
  parse: (log: Log) => LogDescription | null;
}

export interface HandlerResult {
  outcome: ProcessedLogOutcome;
  detail?: string;
  commitmentId?: string | null;
}

const TRIGGER_SOURCES = ['Owner', 'Oracle', 'ParentExecuted'] as const;
const DAY_MS = 86_400_000;

/**
 * Applies verified, final contract logs to the database through the existing
 * service hooks. Every handler is idempotent: replaying a log (after a crash,
 * or from a second listener) changes nothing twice, because each write is a
 * compare-and-set transition or is unique per (txHash, logIndex).
 */
@Injectable()
export class ChainEventHandlersService {
  private readonly logger = new Logger(ChainEventHandlersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly chain: ChainClientService,
    private readonly verifier: RegistrationVerifierService,
    private readonly commitments: CommitmentsService,
    private readonly escrow: EscrowService,
    private readonly executions: ExecutionsService,
    private readonly notifications: NotificationsService,
    private readonly access: ProjectAccessService,
    private readonly audit: AuditService,
  ) {}

  async handle(ctx: LogContext): Promise<HandlerResult> {
    switch (ctx.event.name) {
      case 'CommitmentRegistered':
        return this.registered(ctx);
      case 'CommitmentActivated':
        return this.activated(ctx);
      case 'CommitmentTriggered':
        return this.triggered(ctx);
      case 'CommitmentCancelled':
        return this.cancelledOrExpired(ctx, 'CANCELLED');
      case 'CommitmentExpired':
        return this.cancelledOrExpired(ctx, 'EXPIRED');
      case 'Deposited':
        return this.deposited(ctx);
      case 'EscrowFunded':
        return this.escrowFunded(ctx);
      case 'FundsReleased':
        return this.fundsReleased(ctx);
      case 'FundsRefunded':
        return this.fundsRefunded(ctx);
      case 'MilestoneReleased':
        return this.milestoneReleased(ctx);
      case 'MilestoneExpired':
        return this.milestoneExpired(ctx);
      case 'MilestoneRefunded':
        return this.milestoneRefunded(ctx);
      case 'CommitmentExecuted':
        return this.executed(ctx);
      case 'CommitmentProjectsLinked':
      case 'CommitmentApprovalRulesSet':
      case 'CommitmentMilestonesSet':
        return {
          outcome: 'IGNORED',
          detail: 'Checked as part of the CommitmentRegistered verification',
        };
      case 'Paused':
      case 'Unpaused':
      case 'RoleGranted':
      case 'RoleRevoked':
      case 'RoleAdminChanged':
      case 'EscrowManagerBound':
        this.logger.warn(
          `Operational event ${ctx.event.name} in ${ctx.txHash}: ${ctx.event.args.toString()}`,
        );
        return {
          outcome: 'IGNORED',
          detail: 'Operational event (logged for operators)',
        };
      default:
        return { outcome: 'IGNORED', detail: 'Not used by NEXORA' };
    }
  }

  // ─── CommitmentRegistry ─────────────────────────────────────────────────

  private async registered(ctx: LogContext): Promise<HandlerResult> {
    const id = BigInt(ctx.event.args.commitmentId);
    const verdict = await this.verifier.verify(id, ctx.blockNumber);
    if (!verdict.ok) {
      const detail = `Registration ${id.toString()} not linked: ${verdict.reasons.join('; ')}`;
      if (verdict.commitment) {
        await this.audit.record(this.prisma.client, {
          actorId: null,
          action: 'commitment.onchain_registration_rejected',
          entityType: 'Commitment',
          entityId: verdict.commitment.id,
          metadata: {
            onchainId: id.toString(),
            txHash: ctx.txHash,
            reasons: verdict.reasons,
          },
        });
      }
      return {
        outcome: 'REJECTED',
        detail,
        commitmentId: verdict.commitment?.id ?? null,
      };
    }
    const { commitment, registration } = verdict;
    return this.prisma.client.$transaction(async (tx) => {
      // Compare-and-set: only an unlinked commitment can be linked.
      const linked = await tx.commitment.updateMany({
        where: { id: commitment.id, onchainId: null },
        data: {
          onchainChainId: this.chain.chainId,
          onchainId: id,
          onchainOwner: registration.owner,
          onchainStatus: 'REGISTERED',
          onchainApprovers: registration.approvers,
          onchainAmount: registration.amount.toString(),
          onchainParentId:
            registration.parentId === 0n ? null : registration.parentId,
          onchainParentMilestone:
            registration.parentId === 0n ? null : registration.parentMilestone,
          onchainRegisteredTxHash: ctx.txHash,
          onchainLinkedAt: new Date(),
        },
      });
      if (linked.count !== 1) {
        return {
          outcome: 'REJECTED' as const,
          detail: 'Commitment was linked to another registration first',
          commitmentId: commitment.id,
        };
      }
      await this.audit.record(tx, {
        actorId: null,
        action: 'commitment.onchain_linked',
        entityType: 'Commitment',
        entityId: commitment.id,
        metadata: {
          chainId: this.chain.chainId,
          onchainId: id.toString(),
          owner: registration.owner,
          txHash: ctx.txHash,
          approvers: registration.approvers,
          parentId: registration.parentId.toString(),
          parentMilestone: registration.parentMilestone,
          milestones: registration.milestones.length,
        },
      });
      return {
        outcome: 'APPLIED' as const,
        detail: `Linked on-chain commitment ${id.toString()}`,
        commitmentId: commitment.id,
      };
    });
  }

  private async activated(ctx: LogContext): Promise<HandlerResult> {
    const commitment = await this.linked(ctx);
    if (!commitment) return this.notLinked(ctx);
    return this.prisma.client.$transaction(async (tx) => {
      await this.setOnchainStatus(tx, commitment.id, ['REGISTERED'], 'ACTIVE');
      let detail = 'On-chain status ACTIVE';
      if (commitment.status === 'DRAFT') {
        await this.commitments.transition(
          tx,
          commitment.id,
          ['DRAFT'],
          'ACTIVE',
          {
            actorId: null,
            action: 'commitment.activated_onchain',
            data: { activatedAt: new Date() },
            metadata: { txHash: ctx.txHash },
          },
        );
        detail += '; off-chain DRAFT → ACTIVE';
      }
      return {
        outcome: 'APPLIED' as const,
        detail,
        commitmentId: commitment.id,
      };
    });
  }

  private async triggered(ctx: LogContext): Promise<HandlerResult> {
    const commitment = await this.linked(ctx);
    if (!commitment) return this.notLinked(ctx);
    const source = TRIGGER_SOURCES[Number(ctx.event.args.source)] ?? 'Unknown';
    const expiresAt = new Date(Number(ctx.event.args.expiresAt) * 1000);
    const triggeredAt = new Date(
      expiresAt.getTime() - commitment.deadlineDays * DAY_MS,
    );
    const triggerRef = String(ctx.event.args.triggerRef);
    // Each milestone's own deadline, as the registry set it at trigger time.
    const onchainMilestones = (await this.chain.withTimeout(
      this.chain
        .registry()
        .getFunction('milestonesOf')(BigInt(ctx.event.args.commitmentId), {
          blockTag: ctx.blockNumber,
        }),
    )) as { expiresAt: bigint }[];

    return this.prisma.client.$transaction(async (tx) => {
      await this.setOnchainStatus(
        tx,
        commitment.id,
        ['REGISTERED', 'ACTIVE'],
        'TRIGGERED',
        {
          settlementExpiresAt: expiresAt,
        },
      );
      const details = [
        `On-chain TRIGGERED by ${source}; window ends ${expiresAt.toISOString()}`,
      ];
      const opened = await this.alignMilestones(
        tx,
        commitment.id,
        onchainMilestones,
      );
      if (opened > 0) details.push(`${opened} milestone(s) opened`);
      if (commitment.status === 'ACTIVE') {
        // Reconcile: the sponsor (Owner) or the chain reaction triggered it on-chain.
        const eventId =
          source === 'ParentExecuted' ? null : bytes32ToUuid(triggerRef);
        const event = eventId
          ? await tx.event.findFirst({
              where: { id: eventId, projectId: commitment.upstreamProjectId },
              select: { id: true },
            })
          : null;
        await this.commitments.transition(
          tx,
          commitment.id,
          ['ACTIVE'],
          'TRIGGERED',
          {
            actorId: null,
            action: 'commitment.triggered_onchain',
            data: {
              triggeredAt,
              deadlineAt: expiresAt,
              triggeredByEventId: event?.id ?? null,
            },
            metadata: { txHash: ctx.txHash, source, triggerRef },
          },
        );
        await this.notifications.notify(
          tx,
          await this.access.maintainerUserIds(
            [commitment.downstreamProjectId, commitment.sponsorProjectId],
            tx,
          ),
          {
            type: 'COMMITMENT_TRIGGERED',
            title: `Commitment triggered on-chain: ${commitment.title}`,
            body: `Settlement window ends ${expiresAt.toISOString()}.`,
            entityType: 'Commitment',
            entityId: commitment.id,
          },
        );
        details.push('off-chain ACTIVE → TRIGGERED');
      } else if (
        ['TRIGGERED', 'MIGRATION_SUBMITTED', 'APPROVED'].includes(
          commitment.status,
        )
      ) {
        // The on-chain window is authoritative for settlement.
        await tx.commitment.update({
          where: { id: commitment.id },
          data: { deadlineAt: expiresAt },
        });
        details.push('deadline aligned to the on-chain window');
      }
      return {
        outcome: 'APPLIED' as const,
        detail: details.join('; '),
        commitmentId: commitment.id,
      };
    });
  }

  private async cancelledOrExpired(
    ctx: LogContext,
    to: 'CANCELLED' | 'EXPIRED',
  ): Promise<HandlerResult> {
    const commitment = await this.linked(ctx);
    if (!commitment) return this.notLinked(ctx);
    const details: string[] = [`On-chain status ${to}`];

    if (to === 'EXPIRED') {
      // A release can no longer happen; close any unsettled execution.
      const pending = await this.prisma.client.execution.findMany({
        where: {
          commitmentId: commitment.id,
          status: { in: ['PENDING', 'SUBMITTED'] },
        },
      });
      for (const execution of pending) {
        await this.executions.markFailed(
          execution.id,
          `On-chain settlement window expired (tx ${ctx.txHash})`,
        );
        details.push(`execution ${execution.id} FAILED`);
      }
    }

    return this.prisma.client.$transaction(async (tx) => {
      await this.setOnchainStatus(
        tx,
        commitment.id,
        to === 'CANCELLED' ? ['REGISTERED', 'ACTIVE'] : ['TRIGGERED'],
        to,
      );
      const current = await tx.commitment.findUniqueOrThrow({
        where: { id: commitment.id },
      });
      const from =
        to === 'CANCELLED'
          ? (['DRAFT', 'ACTIVE'] as const)
          : (['TRIGGERED', 'MIGRATION_SUBMITTED', 'APPROVED'] as const);
      if ((from as readonly string[]).includes(current.status)) {
        await this.commitments.transition(
          tx,
          commitment.id,
          [current.status],
          to,
          {
            actorId: null,
            action:
              to === 'CANCELLED'
                ? 'commitment.cancelled_onchain'
                : 'commitment.expired_onchain',
            data:
              to === 'CANCELLED'
                ? { cancelledAt: new Date() }
                : { expiredAt: new Date() },
            metadata: { txHash: ctx.txHash },
          },
        );
        details.push(`off-chain ${current.status} → ${to}`);
      }
      return {
        outcome: 'APPLIED' as const,
        detail: details.join('; '),
        commitmentId: commitment.id,
      };
    });
  }

  // ─── EscrowManager ──────────────────────────────────────────────────────

  private async deposited(ctx: LogContext): Promise<HandlerResult> {
    const commitment = await this.linked(ctx);
    if (!commitment) return this.notLinked(ctx);
    const { from, token, amount, heldBalance } = ctx.event.args;
    const problems = this.checkTokenAndParty(
      commitment,
      lower(token),
      lower(from),
      'depositor',
    );
    if (problems)
      return {
        outcome: 'REJECTED',
        detail: problems,
        commitmentId: commitment.id,
      };

    const decimals = await this.chain.tokenDecimals(lower(token));
    const human = fromBaseUnits(BigInt(amount), decimals);
    const result = await this.prisma.client.$transaction(async (tx) => {
      const pending = await tx.escrowRecord.findFirst({
        where: {
          txHash: ctx.txHash,
          logIndex: null,
          type: 'DEPOSIT',
          status: 'PENDING_CONFIRMATION',
        },
      });
      if (
        pending &&
        pending.commitmentId === commitment.id &&
        pending.amount.eq(human)
      ) {
        await this.escrow.confirmRecord(
          pending.id,
          { blockNumber: BigInt(ctx.blockNumber), logIndex: ctx.logIndex },
          tx,
        );
        return `Confirmed API-recorded deposit ${pending.id} (${human} ${commitment.tokenSymbol})`;
      }
      const { created } = await this.escrow.createConfirmedFromChain(tx, {
        commitmentId: commitment.id,
        type: 'DEPOSIT',
        amount: human,
        tokenAddress: lower(token),
        fromAddress: lower(from),
        toAddress: this.chain.escrowAddress,
        chainId: this.chain.chainId,
        txHash: ctx.txHash,
        logIndex: ctx.logIndex,
        blockNumber: BigInt(ctx.blockNumber),
      });
      const notes = [
        created
          ? `Recorded deposit of ${human} ${commitment.tokenSymbol}`
          : 'Deposit already recorded',
      ];
      if (
        pending &&
        !(await this.receiptHasMatchingDeposit(tx, ctx, pending))
      ) {
        await this.escrow.failRecord(
          tx,
          pending.id,
          `Transaction ${ctx.txHash} deposited ${human} to on-chain commitment ${commitment.onchainId?.toString()}, which does not match this record`,
        );
        notes.push(`API-recorded deposit ${pending.id} FAILED (mismatch)`);
      }
      return notes.join('; ');
    });

    const consistency = await this.heldConsistency(
      commitment.id,
      BigInt(heldBalance),
      decimals,
    );
    return {
      outcome: 'APPLIED',
      detail: consistency ? `${result}; ${consistency}` : result,
      commitmentId: commitment.id,
    };
  }

  private async escrowFunded(ctx: LogContext): Promise<HandlerResult> {
    const commitment = await this.linked(ctx);
    if (!commitment) return this.notLinked(ctx);
    const current = await this.prisma.client.commitment.findUniqueOrThrow({
      where: { id: commitment.id },
      select: { fundingStatus: true },
    });
    return {
      outcome: 'IGNORED',
      detail:
        current.fundingStatus === 'FUNDED'
          ? 'Consistent: commitment is FUNDED from confirmed deposits'
          : `Inconsistent: chain reports fully funded, database reports ${current.fundingStatus}`,
      commitmentId: commitment.id,
    };
  }

  private async fundsReleased(ctx: LogContext): Promise<HandlerResult> {
    const commitment = await this.linked(ctx);
    if (!commitment) return this.notLinked(ctx);
    const { migrationRef, recipient, token, amount } = ctx.event.args;
    const milestoneIndex = Number(ctx.event.args.milestoneIndex);
    const problems = this.checkTokenAndParty(
      commitment,
      lower(token),
      null,
      'recipient',
    );
    if (problems)
      return {
        outcome: 'REJECTED',
        detail: problems,
        commitmentId: commitment.id,
      };
    const milestone = await this.prisma.client.milestone.findUnique({
      where: {
        commitmentId_index: { commitmentId: commitment.id, index: milestoneIndex },
      },
    });
    if (!milestone)
      return {
        outcome: 'REJECTED',
        detail: `The commitment has no milestone ${milestoneIndex}`,
        commitmentId: commitment.id,
      };
    const decimals = await this.chain.tokenDecimals(lower(token));
    const expected = toBaseUnits(milestone.amount.toFixed(), decimals);
    if (expected !== BigInt(amount)) {
      return {
        outcome: 'REJECTED',
        detail: `Released amount ${BigInt(amount).toString()} differs from milestone ${milestoneIndex}'s ${expected.toString()}`,
        commitmentId: commitment.id,
      };
    }
    const human = fromBaseUnits(BigInt(amount), decimals);
    const migrationPrId = bytes32ToUuid(String(migrationRef));
    const details: string[] = [];

    // 1. The money moved: record it and the milestone first.
    await this.prisma.client.$transaction(async (tx) => {
      await tx.milestone.updateMany({
        where: { id: milestone.id, status: { in: ['PENDING', 'OPEN'] } },
        data: {
          status: 'RELEASED',
          releasedAt: new Date(),
          executionRef: String(migrationRef),
        },
      });
      const { created } = await this.escrow.createConfirmedFromChain(tx, {
        commitmentId: commitment.id,
        type: 'RELEASE',
        amount: human,
        tokenAddress: lower(token),
        fromAddress: this.chain.escrowAddress,
        toAddress: lower(recipient),
        chainId: this.chain.chainId,
        txHash: ctx.txHash,
        logIndex: ctx.logIndex,
        blockNumber: BigInt(ctx.blockNumber),
        milestoneIndex,
      });
      details.push(
        created
          ? `Recorded release of ${human} ${commitment.tokenSymbol} for milestone ${milestoneIndex}`
          : 'Release already recorded',
      );
    });

    // 2. Settle the execution (each hook is a compare-and-set transition).
    const execution = migrationPrId
      ? await this.prisma.client.execution.findFirst({
          where: {
            commitmentId: commitment.id,
            migrationPrId,
            milestoneIndex,
            status: { not: 'FAILED' },
          },
          orderBy: { createdAt: 'desc' },
        })
      : null;
    if (!execution) {
      details.push(
        `No open execution for migration ${migrationPrId ?? String(migrationRef)}; funds were released on-chain and need manual reconciliation`,
      );
      await this.audit.record(this.prisma.client, {
        actorId: null,
        action: 'commitment.release_unmatched',
        entityType: 'Commitment',
        entityId: commitment.id,
        metadata: {
          txHash: ctx.txHash,
          migrationRef: String(migrationRef),
          milestoneIndex,
        },
      });
      return {
        outcome: 'APPLIED',
        detail: details.join('; '),
        commitmentId: commitment.id,
      };
    }
    if (execution.status === 'PENDING') {
      await this.executions.markSubmitted(execution.id, ctx.txHash);
      details.push(`execution ${execution.id} SUBMITTED`);
    }
    if (execution.status !== 'CONFIRMED') {
      const { reaction } = await this.executions.markConfirmed(execution.id, {
        blockNumber: BigInt(ctx.blockNumber),
        txHash: ctx.txHash,
      });
      details.push(
        `execution ${execution.id} CONFIRMED; chain reaction triggered ${reaction.triggeredCommitmentIds.length} commitment(s)`,
      );
    }
    return {
      outcome: 'APPLIED',
      detail: details.join('; '),
      commitmentId: commitment.id,
    };
  }

  /**
   * The registry's record of a milestone release. The payment itself is
   * recorded from FundsReleased in the same receipt; this marks the
   * milestone, so a later read never sees it open.
   */
  private async milestoneReleased(ctx: LogContext): Promise<HandlerResult> {
    const commitment = await this.linked(ctx);
    if (!commitment) return this.notLinked(ctx);
    const index = Number(ctx.event.args.milestoneIndex);
    const ref = String(ctx.event.args.executionRef);
    const hasPayment = ctx.receipt.logs.some((log) => {
      if (lower(log.address) !== this.chain.escrowAddress) return false;
      const parsed = ctx.parse(log);
      return (
        parsed?.name === 'FundsReleased' &&
        BigInt(parsed.args.commitmentId) === commitment.onchainId &&
        Number(parsed.args.milestoneIndex) === index
      );
    });
    if (!hasPayment)
      return {
        outcome: 'REJECTED',
        detail: `MilestoneReleased for milestone ${index} without a FundsReleased in the same transaction`,
        commitmentId: commitment.id,
      };
    const updated = await this.prisma.client.milestone.updateMany({
      where: {
        commitmentId: commitment.id,
        index,
        status: { in: ['PENDING', 'OPEN'] },
      },
      data: { status: 'RELEASED', releasedAt: new Date(), executionRef: ref },
    });
    return {
      outcome: 'APPLIED',
      detail:
        updated.count === 1
          ? `Milestone ${index} RELEASED (ref ${ref})`
          : `Milestone ${index} already settled`,
      commitmentId: commitment.id,
    };
  }

  private async milestoneExpired(ctx: LogContext): Promise<HandlerResult> {
    const commitment = await this.linked(ctx);
    if (!commitment) return this.notLinked(ctx);
    const index = Number(ctx.event.args.milestoneIndex);
    const details = [`Milestone ${index} EXPIRED on-chain`];
    // A release of this milestone can no longer happen.
    const open = await this.prisma.client.execution.findMany({
      where: {
        commitmentId: commitment.id,
        milestoneIndex: index,
        status: { in: ['PENDING', 'SUBMITTED'] },
      },
    });
    for (const execution of open) {
      await this.executions.markFailed(
        execution.id,
        `Milestone ${index} expired on-chain (tx ${ctx.txHash})`,
      );
      details.push(`execution ${execution.id} FAILED`);
    }
    const settled = await this.prisma.client.$transaction(async (tx) => {
      const outcome = await this.commitments.expireMilestone(
        tx,
        commitment.id,
        index,
        { actorId: null, txHash: ctx.txHash },
      );
      await this.escrow.recomputeFunding(tx, commitment.id);
      return outcome;
    });
    if (settled) details.push(`off-chain commitment → ${settled}`);
    return {
      outcome: 'APPLIED',
      detail: details.join('; '),
      commitmentId: commitment.id,
    };
  }

  /** One milestone's share of a refund: the confirmed REFUND record. */
  private async milestoneRefunded(ctx: LogContext): Promise<HandlerResult> {
    const commitment = await this.linked(ctx);
    if (!commitment) return this.notLinked(ctx);
    const index = Number(ctx.event.args.milestoneIndex);
    const refund = this.refundLog(ctx, commitment);
    if (!refund || !commitment.tokenAddress || !commitment.onchainOwner)
      return {
        outcome: 'REJECTED',
        detail: 'MilestoneRefunded without a FundsRefunded in the same transaction',
        commitmentId: commitment.id,
      };
    const problems = this.checkTokenAndParty(
      commitment,
      lower(refund.args.token),
      lower(refund.args.owner),
      'refund recipient',
    );
    if (problems)
      return { outcome: 'REJECTED', detail: problems, commitmentId: commitment.id };
    const decimals = await this.chain.tokenDecimals(commitment.tokenAddress);
    const human = fromBaseUnits(BigInt(ctx.event.args.amount), decimals);
    const { created } = await this.prisma.client.$transaction((tx) =>
      this.escrow.createConfirmedFromChain(tx, {
        commitmentId: commitment.id,
        type: 'REFUND',
        amount: human,
        tokenAddress: commitment.tokenAddress!,
        fromAddress: this.chain.escrowAddress,
        toAddress: commitment.onchainOwner!,
        chainId: this.chain.chainId,
        txHash: ctx.txHash,
        logIndex: ctx.logIndex,
        blockNumber: BigInt(ctx.blockNumber),
        milestoneIndex: index,
      }),
    );
    return {
      outcome: 'APPLIED',
      detail: created
        ? `Recorded refund of ${human} ${commitment.tokenSymbol} for milestone ${index}`
        : 'Refund already recorded',
      commitmentId: commitment.id,
    };
  }

  /**
   * CommitmentExecuted: every milestone is settled and at least one was
   * released. Emitted by the last release, or by the expiry of the last open
   * milestone after an earlier release.
   */
  private async executed(ctx: LogContext): Promise<HandlerResult> {
    const commitment = await this.linked(ctx);
    if (!commitment) return this.notLinked(ctx);
    await this.prisma.client.$transaction((tx) =>
      this.setOnchainStatus(tx, commitment.id, ['TRIGGERED'], 'EXECUTED'),
    );
    return {
      outcome: 'APPLIED',
      detail: 'On-chain status EXECUTED',
      commitmentId: commitment.id,
    };
  }

  private async fundsRefunded(ctx: LogContext): Promise<HandlerResult> {
    const commitment = await this.linked(ctx);
    if (!commitment) return this.notLinked(ctx);
    const { owner, token, amount, reason } = ctx.event.args;
    const problems = this.checkTokenAndParty(
      commitment,
      lower(token),
      lower(owner),
      'refund recipient',
    );
    if (problems)
      return {
        outcome: 'REJECTED',
        detail: problems,
        commitmentId: commitment.id,
      };
    const decimals = await this.chain.tokenDecimals(lower(token));
    const human = fromBaseUnits(BigInt(amount), decimals);
    const to = Number(reason) === 0 ? 'CANCELLED' : 'EXPIRED';
    // An expiry refund is attributed per milestone by MilestoneRefunded logs
    // in the same receipt; those are the records. Check they add up.
    const parts = ctx.receipt.logs
      .filter((log) => lower(log.address) === this.chain.escrowAddress)
      .map((log) => ctx.parse(log))
      .filter(
        (p) =>
          p?.name === 'MilestoneRefunded' &&
          BigInt(p.args.commitmentId) === commitment.onchainId,
      );
    if (parts.length > 0) {
      const sum = parts.reduce((acc, p) => acc + BigInt(p!.args.amount), 0n);
      return {
        outcome: sum === BigInt(amount) ? 'IGNORED' : 'REJECTED',
        detail:
          sum === BigInt(amount)
            ? `Refund of ${human} ${commitment.tokenSymbol} (${to}) recorded per milestone`
            : `Milestone refunds add up to ${sum.toString()}, not ${BigInt(amount).toString()}`,
        commitmentId: commitment.id,
      };
    }
    await this.prisma.client.$transaction(async (tx) => {
      await this.escrow.createConfirmedFromChain(tx, {
        commitmentId: commitment.id,
        type: 'REFUND',
        amount: human,
        tokenAddress: lower(token),
        fromAddress: this.chain.escrowAddress,
        toAddress: lower(owner),
        chainId: this.chain.chainId,
        txHash: ctx.txHash,
        logIndex: ctx.logIndex,
        blockNumber: BigInt(ctx.blockNumber),
      });
    });
    // refund() may expire the commitment in the same transaction; the
    // CommitmentExpired / CommitmentCancelled logs reconcile the status.
    return {
      outcome: 'APPLIED',
      detail: `Recorded refund of ${human} ${commitment.tokenSymbol} (${to})`,
      commitmentId: commitment.id,
    };
  }

  // ─── helpers ────────────────────────────────────────────────────────────

  /** The FundsRefunded log of this commitment in the same receipt. */
  private refundLog(ctx: LogContext, commitment: Commitment) {
    for (const log of ctx.receipt.logs) {
      if (lower(log.address) !== this.chain.escrowAddress) continue;
      const parsed = ctx.parse(log);
      if (
        parsed?.name === 'FundsRefunded' &&
        BigInt(parsed.args.commitmentId) === commitment.onchainId
      )
        return parsed;
    }
    return null;
  }

  /**
   * Opens pending milestones and sets every open milestone's deadline to the
   * registry's. Returns how many milestones were opened.
   */
  private async alignMilestones(
    tx: Db,
    commitmentId: string,
    onchain: { expiresAt: bigint }[],
  ): Promise<number> {
    let opened = 0;
    for (const [index, m] of onchain.entries()) {
      const deadlineAt = new Date(Number(m.expiresAt) * 1000);
      const open = await tx.milestone.updateMany({
        where: { commitmentId, index, status: 'PENDING' },
        data: { status: 'OPEN', deadlineAt },
      });
      opened += open.count;
      await tx.milestone.updateMany({
        where: { commitmentId, index, status: 'OPEN' },
        data: { deadlineAt },
      });
    }
    return opened;
  }

  private async linked(ctx: LogContext): Promise<Commitment | null> {
    return this.prisma.client.commitment.findUnique({
      where: {
        onchainChainId_onchainId: {
          onchainChainId: this.chain.chainId,
          onchainId: BigInt(ctx.event.args.commitmentId),
        },
      },
    });
  }

  private notLinked(ctx: LogContext): HandlerResult {
    return {
      outcome: 'IGNORED',
      detail: `On-chain commitment ${BigInt(ctx.event.args.commitmentId).toString()} is not linked to a NEXORA commitment`,
    };
  }

  private checkTokenAndParty(
    commitment: Commitment,
    token: string,
    party: string | null,
    role: string,
  ): string | null {
    if (commitment.tokenAddress !== token)
      return `Token ${token} differs from the commitment token ${commitment.tokenAddress}`;
    if (party && party !== commitment.onchainOwner)
      return `The ${role} ${party} is not the registered owner ${commitment.onchainOwner}`;
    return null;
  }

  private async setOnchainStatus(
    tx: Db,
    commitmentId: string,
    from: OnchainCommitmentStatus[],
    to: OnchainCommitmentStatus,
    extra: Prisma.CommitmentUpdateManyMutationInput = {},
  ) {
    // Only moves forward; replays and out-of-order reads are no-ops.
    await tx.commitment.updateMany({
      where: { id: commitmentId, onchainStatus: { in: from } },
      data: { ...extra, onchainStatus: to },
    });
    if (Object.keys(extra).length > 0) {
      await tx.commitment.updateMany({
        where: { id: commitmentId },
        data: extra,
      });
    }
  }

  /**
   * Whether another Deposited log in the same receipt belongs to the API
   * record's commitment, in which case that log will confirm it instead.
   */
  private async receiptHasMatchingDeposit(
    tx: Db,
    ctx: LogContext,
    pending: { commitmentId: string },
  ): Promise<boolean> {
    const owner = await tx.commitment.findUnique({
      where: { id: pending.commitmentId },
      select: { onchainId: true },
    });
    if (owner?.onchainId == null) return false;
    return ctx.receipt.logs.some((log) => {
      if (log.index === ctx.logIndex) return false;
      if (lower(log.address) !== this.chain.escrowAddress) return false;
      const parsed = ctx.parse(log);
      return (
        parsed?.name === 'Deposited' &&
        BigInt(parsed.args.commitmentId) === owner.onchainId
      );
    });
  }

  private async heldConsistency(
    commitmentId: string,
    heldBalance: bigint,
    decimals: number,
  ): Promise<string | null> {
    const current = await this.prisma.client.commitment.findUniqueOrThrow({
      where: { id: commitmentId },
      select: { fundedAmount: true },
    });
    const onchain = fromBaseUnits(heldBalance, decimals);
    if (current.fundedAmount.eq(onchain)) return null;
    this.logger.warn(
      `Commitment ${commitmentId}: database holds ${current.fundedAmount.toString()}, chain holds ${onchain}`,
    );
    return `Inconsistent: database holds ${current.fundedAmount.toString()}, chain holds ${onchain}`;
  }
}
