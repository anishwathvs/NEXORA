import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { ConfigService } from '@nestjs/config';
import type { Commitment, Prisma } from '../../generated/prisma/client.js';
import { AuditService, type Db } from '../../common/audit/audit.service.js';
import type { Page } from '../../common/validation/schemas.js';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ChainReactionService } from '../chain-reaction/chain-reaction.service.js';
import { CommitmentsService } from '../commitments/commitments.service.js';
import { settledOutcome } from '../commitments/milestone-rules.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { ProjectAccessService } from '../projects/project-access.service.js';

/**
 * Execution history of approved commitments.
 *
 * `createPending` runs when a migration is approved. The submit / confirm /
 * fail transitions are hooks for the blockchain integration (transaction
 * sender and confirmation listener); they are deliberately not exposed over
 * HTTP so no client can claim an on-chain confirmation.
 */
@Injectable()
export class ExecutionsService {
  private readonly chainId: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly commitments: CommitmentsService,
    private readonly chainReaction: ChainReactionService,
    private readonly access: ProjectAccessService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.chainId = config.get('CHAIN_ID', { infer: true });
  }

  async createPending(
    db: Db,
    commitment: Commitment,
    migrationPrId: string,
    actorId: string,
    milestone: { index: number; amount: Prisma.Decimal },
  ) {
    const downstream = await db.project.findUniqueOrThrow({
      where: { id: commitment.downstreamProjectId },
    });
    const execution = await db.execution.create({
      data: {
        commitmentId: commitment.id,
        migrationPrId,
        milestoneIndex: milestone.index,
        status: 'PENDING',
        amount: milestone.amount,
        tokenSymbol: commitment.tokenSymbol,
        recipientAddress:
          commitment.recipientAddress ?? downstream.payoutAddress,
        chainId: this.chainId,
        triggeredById: actorId,
      },
    });
    await this.audit.record(db, {
      actorId,
      action: 'execution.created',
      entityType: 'Execution',
      entityId: execution.id,
      metadata: {
        commitmentId: commitment.id,
        milestoneIndex: milestone.index,
        status: 'PENDING',
      },
    });
    return execution;
  }

  async list(query: {
    commitmentId?: string;
    projectId?: string;
    status?: 'PENDING' | 'SUBMITTED' | 'CONFIRMED' | 'FAILED';
    skip: number;
    take: number;
  }): Promise<Page<unknown>> {
    const where: Prisma.ExecutionWhereInput = {
      ...(query.commitmentId ? { commitmentId: query.commitmentId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.projectId
        ? {
            commitment: {
              OR: [
                { sponsorProjectId: query.projectId },
                { upstreamProjectId: query.projectId },
                { downstreamProjectId: query.projectId },
              ],
            },
          }
        : {}),
    };
    const db = this.prisma.client;
    const [items, total] = await db.$transaction([
      db.execution.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: query.skip,
        take: query.take,
        include: {
          commitment: {
            select: {
              id: true,
              title: true,
              status: true,
              upstreamProjectId: true,
              downstreamProjectId: true,
              sponsorProjectId: true,
              milestones: {
                orderBy: { index: 'asc' },
                select: {
                  index: true,
                  title: true,
                  amount: true,
                  requiredApprovals: true,
                  status: true,
                  deadlineAt: true,
                },
              },
            },
          },
          migrationPr: {
            select: {
              id: true,
              prUrl: true,
              reviewStatus: true,
              milestoneIndex: true,
            },
          },
        },
      }),
      db.execution.count({ where }),
    ]);
    return { items, total, skip: query.skip, take: query.take };
  }

  async get(id: string) {
    const execution = await this.prisma.client.execution.findUnique({
      where: { id },
      include: {
        commitment: {
          include: {
            milestones: {
              orderBy: { index: 'asc' },
              select: {
                index: true,
                title: true,
                amount: true,
                requiredApprovals: true,
                status: true,
                deadlineAt: true,
              },
            },
          },
        },
        migrationPr: {
          include: {
            approvals: {
              orderBy: { createdAt: 'asc' },
              include: {
                approver: {
                  select: {
                    id: true,
                    walletAddress: true,
                    displayName: true,
                    githubUsername: true,
                  },
                },
              },
            },
          },
        },
        reactionEvents: {
          select: {
            id: true,
            type: true,
            status: true,
            projectId: true,
            impactSummary: true,
          },
        },
      },
    });
    if (!execution) throw new NotFoundException(`Execution ${id} not found`);
    return execution;
  }

  // ─── Blockchain integration hooks (not exposed over HTTP) ───────────────

  async markSubmitted(id: string, txHash: string) {
    return this.prisma.client.$transaction(async (tx) => {
      const execution = await this.claim(tx, id, 'PENDING', {
        status: 'SUBMITTED',
        txHash,
        submittedAt: new Date(),
      });
      await this.commitments.transition(
        tx,
        execution.commitmentId,
        ['APPROVED'],
        'EXECUTING',
        {
          actorId: null,
          action: 'commitment.execution_submitted',
          metadata: { executionId: id, txHash },
        },
      );
      await this.audit.record(tx, {
        actorId: null,
        action: 'execution.submitted',
        entityType: 'Execution',
        entityId: id,
        metadata: { txHash },
      });
      return execution;
    });
  }

  /**
   * Records an on-chain confirmation and then lets the Chain Reaction Engine
   * activate commitments that depend on this migration.
   */
  async markConfirmed(
    id: string,
    confirmation: { blockNumber: bigint; txHash?: string },
  ) {
    const execution = await this.prisma.client.$transaction(async (tx) => {
      const confirmed = await this.claim(tx, id, 'SUBMITTED', {
        status: 'CONFIRMED',
        blockNumber: confirmation.blockNumber,
        // The settling transaction can differ from the one first submitted
        // (anyone may submit a release); record the one that succeeded.
        ...(confirmation.txHash ? { txHash: confirmation.txHash } : {}),
        confirmedAt: new Date(),
      });
      // The confirmed payment settles its milestone (the listener may have
      // marked it already from MilestoneReleased in the same receipt); the
      // commitment is executed once no milestone is open.
      await tx.milestone.updateMany({
        where: {
          commitmentId: confirmed.commitmentId,
          index: confirmed.milestoneIndex,
          status: { in: ['PENDING', 'OPEN'] },
        },
        data: { status: 'RELEASED', releasedAt: new Date() },
      });
      const milestones = await tx.milestone.findMany({
        where: { commitmentId: confirmed.commitmentId },
        select: { status: true },
      });
      const outcome = settledOutcome(milestones.map((m) => m.status));
      await this.commitments.transition(
        tx,
        confirmed.commitmentId,
        ['EXECUTING'],
        outcome === 'OPEN' ? 'TRIGGERED' : 'EXECUTED',
        outcome === 'OPEN'
          ? {
              actorId: null,
              action: 'commitment.milestone_executed',
              metadata: {
                executionId: id,
                milestoneIndex: confirmed.milestoneIndex,
                txHash: confirmed.txHash,
              },
            }
          : {
              actorId: null,
              action: 'commitment.executed',
              data: { executedAt: new Date() },
              metadata: { executionId: id, txHash: confirmed.txHash },
            },
      );
      await this.audit.record(tx, {
        actorId: null,
        action: 'execution.confirmed',
        entityType: 'Execution',
        entityId: id,
        metadata: {
          blockNumber: confirmation.blockNumber.toString(),
          txHash: confirmed.txHash,
        },
      });
      const commitment = await tx.commitment.findUniqueOrThrow({
        where: { id: confirmed.commitmentId },
      });
      await this.notifications.notify(
        tx,
        await this.access.maintainerUserIds(
          [commitment.downstreamProjectId, commitment.sponsorProjectId],
          tx,
        ),
        {
          type: 'EXECUTION_UPDATED',
          title: `Execution confirmed: ${commitment.title}`,
          body: `Transaction ${confirmed.txHash} was confirmed in block ${confirmation.blockNumber.toString()}.`,
          entityType: 'Execution',
          entityId: id,
        },
      );
      return confirmed;
    });
    const reaction = await this.chainReaction.handleConfirmedExecution(
      execution.id,
    );
    return { execution, reaction };
  }

  async markFailed(id: string, reason: string) {
    return this.prisma.client.$transaction(async (tx) => {
      const current = await tx.execution.findUnique({ where: { id } });
      if (!current) throw new NotFoundException(`Execution ${id} not found`);
      const failed = await this.claim(
        tx,
        id,
        current.status === 'SUBMITTED' ? 'SUBMITTED' : 'PENDING',
        {
          status: 'FAILED',
          failureReason: reason.slice(0, 500),
        },
      );
      if (current.status === 'SUBMITTED') {
        await this.commitments.transition(
          tx,
          failed.commitmentId,
          ['EXECUTING'],
          'APPROVED',
          {
            actorId: null,
            action: 'commitment.execution_failed',
            metadata: { executionId: id, reason },
          },
        );
      }
      await this.audit.record(tx, {
        actorId: null,
        action: 'execution.failed',
        entityType: 'Execution',
        entityId: id,
        metadata: { reason },
      });
      return failed;
    });
  }

  /**
   * Queues a new release attempt after a FAILED one (its transaction
   * reverted on-chain, so nothing was paid). Allowed for maintainers of the
   * upstream or sponsor project, and admins, while the commitment is still
   * APPROVED and the milestone open. The failed row stays as history; at most
   * one live (pending, submitted or confirmed) execution per milestone exists.
   */
  async retry(id: string, user: AuthUser) {
    const failed = await this.prisma.client.execution.findUnique({
      where: { id },
      include: { commitment: true },
    });
    if (!failed) throw new NotFoundException(`Execution ${id} not found`);
    const { commitment } = failed;
    if (user.role !== 'ADMIN') {
      const reviewer =
        !(await this.access.isMaintainer(
          commitment.downstreamProjectId,
          user.id,
        )) &&
        ((await this.access.isMaintainer(
          commitment.upstreamProjectId,
          user.id,
        )) ||
          (await this.access.isMaintainer(
            commitment.sponsorProjectId,
            user.id,
          )));
      if (!reviewer)
        throw new ForbiddenException(
          'Only maintainers of the upstream or sponsor project can retry a release',
        );
    }
    return this.prisma.client.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Commitment" WHERE id = ${commitment.id}::uuid FOR UPDATE`;
      const current = await tx.execution.findUniqueOrThrow({ where: { id } });
      if (current.status !== 'FAILED')
        throw new ConflictException(
          `Execution is ${current.status}; only a FAILED execution can be retried`,
        );
      const c = await tx.commitment.findUniqueOrThrow({
        where: { id: commitment.id },
      });
      if (c.status !== 'APPROVED')
        throw new ConflictException(
          `Commitment is ${c.status}; a release can only be retried while it is APPROVED`,
        );
      const milestone = await tx.milestone.findUniqueOrThrow({
        where: {
          commitmentId_index: {
            commitmentId: c.id,
            index: current.milestoneIndex,
          },
        },
      });
      if (milestone.status !== 'OPEN')
        throw new ConflictException(
          `Milestone ${milestone.index + 1} is ${milestone.status}`,
        );
      const live = await tx.execution.count({
        where: {
          commitmentId: c.id,
          milestoneIndex: current.milestoneIndex,
          status: { in: ['PENDING', 'SUBMITTED', 'CONFIRMED'] },
        },
      });
      if (live > 0)
        throw new ConflictException(
          `Milestone ${milestone.index + 1} already has a release in progress or paid`,
        );
      if (!current.migrationPrId)
        throw new ConflictException('The execution has no migration');
      const next = await this.createPending(
        tx,
        c,
        current.migrationPrId,
        user.id,
        { index: milestone.index, amount: milestone.amount },
      );
      await this.audit.record(tx, {
        actorId: user.id,
        action: 'execution.retried',
        entityType: 'Execution',
        entityId: next.id,
        metadata: {
          previousExecutionId: id,
          previousFailure: current.failureReason,
        },
      });
      return next;
    });
  }

  private async claim(
    db: Db,
    id: string,
    from: 'PENDING' | 'SUBMITTED',
    data: Prisma.ExecutionUncheckedUpdateManyInput,
  ) {
    const result = await db.execution.updateMany({
      where: { id, status: from },
      data,
    });
    if (result.count !== 1) {
      const current = await db.execution.findUnique({
        where: { id },
        select: { status: true },
      });
      if (!current) throw new NotFoundException(`Execution ${id} not found`);
      throw new ConflictException(
        `Execution is ${current.status}, expected ${from}`,
      );
    }
    return db.execution.findUniqueOrThrow({ where: { id } });
  }
}
