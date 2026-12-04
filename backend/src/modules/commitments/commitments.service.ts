import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  type Commitment,
  type CommitmentStatus,
} from '../../generated/prisma/client.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { AuditService, type Db } from '../../common/audit/audit.service.js';
import type { Page } from '../../common/validation/schemas.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ProjectAccessService } from '../projects/project-access.service.js';
import {
  assertTransition,
  describeCommitment,
  TERMINAL_STATUSES,
  validateCommitmentTerms,
} from './commitment-rules.js';
import {
  defaultMilestone,
  settledOutcome,
  validateMilestonePlan,
  type MilestoneTerms,
} from './milestone-rules.js';

const DAY_MS = 86_400_000;
import type {
  CreateCommitmentDto,
  ListCommitmentsDto,
  UpdateCommitmentDto,
} from './commitments.dto.js';

const projectSummary = {
  id: true,
  name: true,
  githubFullName: true,
  payoutAddress: true,
  status: true,
} as const;

export interface CommitmentValidation {
  valid: boolean;
  errors: string[];
  warnings: string[];
  dependencyId: string | null;
  summary: string | null;
}

export interface TransitionOptions {
  actorId: string | null;
  action: string;
  data?: Prisma.CommitmentUncheckedUpdateManyInput;
  metadata?: Prisma.InputJsonObject;
}

@Injectable()
export class CommitmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly audit: AuditService,
  ) {}

  // ─── Validation ─────────────────────────────────────────────────────────

  /** Validates terms and references without writing anything. */
  async validate(
    dto: CreateCommitmentDto,
    user: AuthUser,
  ): Promise<CommitmentValidation> {
    const db = this.prisma.client;
    const errors = validateCommitmentTerms({
      sponsorProjectId: dto.sponsorProjectId,
      upstreamProjectId: dto.upstreamProjectId,
      downstreamProjectId: dto.downstreamProjectId,
      triggerEventType: dto.trigger.eventType,
      minSeverity: dto.conditions.minSeverity,
      requireMajorVersionBump: dto.conditions.requireMajorVersionBump,
      requiredApprovals: dto.conditions.requiredApprovals,
      deadlineDays: dto.conditions.deadlineDays,
      requireFullFunding: dto.conditions.requireFullFunding,
    });
    errors.push(
      ...validateMilestonePlan(this.milestonePlan(dto), {
        amount: dto.action.amount,
        deadlineDays: dto.conditions.deadlineDays,
        requiredApprovals: dto.conditions.requiredApprovals,
      }),
    );
    const warnings: string[] = [];

    const ids = [
      ...new Set([
        dto.sponsorProjectId,
        dto.upstreamProjectId,
        dto.downstreamProjectId,
      ]),
    ];
    const projects = await db.project.findMany({
      where: { id: { in: ids } },
      select: projectSummary,
    });
    const byId = new Map(projects.map((p) => [p.id, p]));
    for (const [label, id] of [
      ['sponsor', dto.sponsorProjectId],
      ['upstream', dto.upstreamProjectId],
      ['downstream', dto.downstreamProjectId],
    ] as const) {
      const project = byId.get(id);
      if (!project) errors.push(`${label} project ${id} does not exist`);
      else if (project.status !== 'ACTIVE')
        errors.push(`${label} project ${project.githubFullName} is archived`);
    }

    if (user.role !== 'ADMIN' && byId.has(dto.sponsorProjectId)) {
      if (!(await this.access.isMaintainer(dto.sponsorProjectId, user.id))) {
        errors.push('you must be a maintainer of the sponsor project');
      }
    }

    const dependency = await db.dependency.findUnique({
      where: {
        upstreamProjectId_downstreamProjectId: {
          upstreamProjectId: dto.upstreamProjectId,
          downstreamProjectId: dto.downstreamProjectId,
        },
      },
      select: { id: true },
    });
    if (
      !dependency &&
      byId.has(dto.upstreamProjectId) &&
      byId.has(dto.downstreamProjectId)
    ) {
      errors.push(
        'the downstream project does not declare a direct dependency on the upstream project',
      );
    }

    const downstream = byId.get(dto.downstreamProjectId);
    if (
      downstream &&
      !dto.action.recipientAddress &&
      !downstream.payoutAddress
    ) {
      warnings.push(
        'no recipientAddress given and the downstream project has no payoutAddress; set one before execution',
      );
    }

    const reviewers = await this.eligibleReviewerCount(
      dto.upstreamProjectId,
      dto.sponsorProjectId,
      dto.downstreamProjectId,
    );
    if (reviewers < dto.conditions.requiredApprovals) {
      warnings.push(
        `only ${reviewers} eligible reviewer(s) (maintainers of the upstream or sponsor project who do not maintain the downstream project) for ${dto.conditions.requiredApprovals} required approval(s)`,
      );
    }

    if (dependency) {
      const duplicate = await db.commitment.count({
        where: {
          dependencyId: dependency.id,
          sponsorProjectId: dto.sponsorProjectId,
          triggerEventType: dto.trigger.eventType,
          status: {
            in: ['DRAFT', 'ACTIVE', 'TRIGGERED', 'MIGRATION_SUBMITTED'],
          },
        },
      });
      if (duplicate > 0)
        warnings.push(
          'the sponsor already has an open commitment with the same trigger on this dependency',
        );
    }

    const upstream = byId.get(dto.upstreamProjectId);
    return {
      valid: errors.length === 0,
      errors,
      warnings,
      dependencyId: dependency?.id ?? null,
      summary:
        upstream && downstream
          ? describeCommitment({
              triggerEventType: dto.trigger.eventType,
              minSeverity: dto.conditions.minSeverity ?? null,
              requireMajorVersionBump: dto.conditions.requireMajorVersionBump,
              requiredApprovals: dto.conditions.requiredApprovals,
              deadlineDays: dto.conditions.deadlineDays,
              requireFullFunding: dto.conditions.requireFullFunding,
              amount: dto.action.amount,
              tokenSymbol: dto.action.tokenSymbol,
              upstreamName: upstream.name,
              downstreamName: downstream.name,
            })
          : null,
    };
  }

  /** The milestone plan of a create request (default: one milestone). */
  milestonePlan(dto: CreateCommitmentDto): MilestoneTerms[] {
    return (
      dto.milestones ?? [
        defaultMilestone({
          amount: dto.action.amount,
          deadlineDays: dto.conditions.deadlineDays,
          requiredApprovals: dto.conditions.requiredApprovals,
        }),
      ]
    );
  }

  private async eligibleReviewerCount(
    upstreamId: string,
    sponsorId: string,
    downstreamId: string,
  ): Promise<number> {
    const db = this.prisma.client;
    const reviewers = await db.maintainer.findMany({
      where: { projectId: { in: [upstreamId, sponsorId] } },
      select: { userId: true },
    });
    const downstream = new Set(
      (
        await db.maintainer.findMany({
          where: { projectId: downstreamId },
          select: { userId: true },
        })
      ).map((m) => m.userId),
    );
    return new Set(
      reviewers.map((r) => r.userId).filter((id) => !downstream.has(id)),
    ).size;
  }

  // ─── CRUD ───────────────────────────────────────────────────────────────

  async create(dto: CreateCommitmentDto, user: AuthUser) {
    await this.access.assertCanManage(dto.sponsorProjectId, user);
    const validation = await this.validate(dto, user);
    if (!validation.valid || !validation.dependencyId) {
      throw new BadRequestException({
        message: 'Commitment is invalid',
        errors: validation.errors,
      });
    }
    const dependencyId = validation.dependencyId;

    return this.prisma.client.$transaction(async (tx) => {
      const commitment = await tx.commitment.create({
        data: {
          title: dto.title,
          description: dto.description,
          sponsorProjectId: dto.sponsorProjectId,
          upstreamProjectId: dto.upstreamProjectId,
          downstreamProjectId: dto.downstreamProjectId,
          dependencyId,
          createdById: user.id,
          triggerEventType: dto.trigger.eventType,
          minSeverity: dto.conditions.minSeverity ?? null,
          requireMajorVersionBump: dto.conditions.requireMajorVersionBump,
          requiredApprovals: dto.conditions.requiredApprovals,
          deadlineDays: dto.conditions.deadlineDays,
          requireFullFunding: dto.conditions.requireFullFunding,
          actionType: dto.action.type,
          amount: dto.action.amount,
          tokenSymbol: dto.action.tokenSymbol,
          tokenAddress: dto.action.tokenAddress,
          recipientAddress: dto.action.recipientAddress,
          milestones: {
            create: this.milestonePlan(dto).map((m, index) => ({
              index,
              title: m.title,
              amount: m.amount,
              deadlineDays: m.deadlineDays,
              requiredApprovals: m.requiredApprovals,
            })),
          },
        },
      });
      await this.audit.record(tx, {
        actorId: user.id,
        action: 'commitment.created',
        entityType: 'Commitment',
        entityId: commitment.id,
        metadata: {
          summary: validation.summary,
          warnings: validation.warnings,
        },
      });
      return {
        ...commitment,
        summary: validation.summary,
        warnings: validation.warnings,
      };
    });
  }

  async update(id: string, dto: UpdateCommitmentDto, user: AuthUser) {
    const current = await this.getRaw(id);
    await this.access.assertCanManage(current.sponsorProjectId, user);
    if (current.status !== 'DRAFT')
      throw new ConflictException('Only DRAFT commitments can be edited');
    if (current.onchainId !== null)
      throw new ConflictException(
        'This commitment is registered on-chain; its terms can no longer change',
      );

    const merged: CreateCommitmentDto = {
      title: dto.title ?? current.title,
      description:
        (dto.description === undefined
          ? current.description
          : dto.description) ?? undefined,
      sponsorProjectId: current.sponsorProjectId,
      upstreamProjectId: current.upstreamProjectId,
      downstreamProjectId: current.downstreamProjectId,
      trigger: {
        eventType: dto.trigger?.eventType ?? current.triggerEventType,
      },
      conditions: {
        minSeverity:
          dto.conditions?.minSeverity === undefined
            ? current.minSeverity
            : dto.conditions.minSeverity,
        requireMajorVersionBump:
          dto.conditions?.requireMajorVersionBump ??
          current.requireMajorVersionBump,
        requiredApprovals:
          dto.conditions?.requiredApprovals ?? current.requiredApprovals,
        deadlineDays: dto.conditions?.deadlineDays ?? current.deadlineDays,
        requireFullFunding:
          dto.conditions?.requireFullFunding ?? current.requireFullFunding,
      },
      action: {
        type: dto.action?.type ?? current.actionType,
        amount: dto.action?.amount ?? current.amount.toString(),
        tokenSymbol: dto.action?.tokenSymbol ?? current.tokenSymbol,
        tokenAddress:
          dto.action?.tokenAddress ?? current.tokenAddress ?? undefined,
        recipientAddress:
          dto.action?.recipientAddress ?? current.recipientAddress ?? undefined,
      },
    };
    const existing = await this.prisma.client.milestone.findMany({
      where: { commitmentId: id },
      orderBy: { index: 'asc' },
    });
    // A single-milestone commitment keeps following the commitment terms;
    // a multi-milestone plan changes only when a new plan is sent.
    merged.milestones =
      dto.milestones ??
      (existing.length > 1
        ? existing.map((m) => ({
            title: m.title,
            amount: m.amount.toFixed(),
            deadlineDays: m.deadlineDays,
            requiredApprovals: m.requiredApprovals,
          }))
        : [
            {
              ...defaultMilestone({
                amount: merged.action.amount,
                deadlineDays: merged.conditions.deadlineDays,
                requiredApprovals: merged.conditions.requiredApprovals,
              }),
              title: existing[0]?.title ?? 'Full migration',
            },
          ]);
    const validation = await this.validate(merged, user);
    if (!validation.valid)
      throw new BadRequestException({
        message: 'Commitment is invalid',
        errors: validation.errors,
      });

    return this.prisma.client.$transaction(async (tx) => {
      const result = await tx.commitment.updateMany({
        where: { id, status: 'DRAFT' },
        data: {
          title: merged.title,
          description: merged.description ?? null,
          triggerEventType: merged.trigger.eventType,
          minSeverity: merged.conditions.minSeverity ?? null,
          requireMajorVersionBump: merged.conditions.requireMajorVersionBump,
          requiredApprovals: merged.conditions.requiredApprovals,
          deadlineDays: merged.conditions.deadlineDays,
          requireFullFunding: merged.conditions.requireFullFunding,
          amount: merged.action.amount,
          tokenSymbol: merged.action.tokenSymbol,
          tokenAddress: merged.action.tokenAddress ?? null,
          recipientAddress: merged.action.recipientAddress ?? null,
        },
      });
      if (result.count !== 1)
        throw new ConflictException(
          'Commitment changed concurrently; reload and retry',
        );
      await tx.milestone.deleteMany({ where: { commitmentId: id } });
      await tx.milestone.createMany({
        data: merged.milestones!.map((m, index) => ({
          commitmentId: id,
          index,
          title: m.title,
          amount: m.amount,
          deadlineDays: m.deadlineDays,
          requiredApprovals: m.requiredApprovals,
        })),
      });
      await this.audit.record(tx, {
        actorId: user.id,
        action: 'commitment.updated',
        entityType: 'Commitment',
        entityId: id,
        metadata: { fields: Object.keys(dto) },
      });
      return tx.commitment.findUniqueOrThrow({ where: { id } });
    });
  }

  async list(
    query: ListCommitmentsDto,
    user: AuthUser,
  ): Promise<Page<unknown>> {
    let mine: Prisma.CommitmentWhereInput = {};
    if (query.mine) {
      const projectIds = (
        await this.prisma.client.maintainer.findMany({
          where: { userId: user.id },
          select: { projectId: true },
        })
      ).map((m) => m.projectId);
      mine = {
        OR: [
          { sponsorProjectId: { in: projectIds } },
          { upstreamProjectId: { in: projectIds } },
          { downstreamProjectId: { in: projectIds } },
        ],
      };
    }
    const where: Prisma.CommitmentWhereInput = {
      AND: [mine],
      ...(query.status ? { status: query.status } : {}),
      ...(query.fundingStatus ? { fundingStatus: query.fundingStatus } : {}),
      ...(query.projectId
        ? query.role === 'sponsor'
          ? { sponsorProjectId: query.projectId }
          : query.role === 'upstream'
            ? { upstreamProjectId: query.projectId }
            : query.role === 'downstream'
              ? { downstreamProjectId: query.projectId }
              : {
                  OR: [
                    { sponsorProjectId: query.projectId },
                    { upstreamProjectId: query.projectId },
                    { downstreamProjectId: query.projectId },
                  ],
                }
        : {}),
    };
    const db = this.prisma.client;
    const [items, total] = await db.$transaction([
      db.commitment.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: query.skip,
        take: query.take,
        include: {
          sponsorProject: { select: projectSummary },
          upstreamProject: { select: projectSummary },
          downstreamProject: { select: projectSummary },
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
      }),
      db.commitment.count({ where }),
    ]);
    return { items, total, skip: query.skip, take: query.take };
  }

  async get(id: string) {
    const commitment = await this.prisma.client.commitment.findUnique({
      where: { id },
      include: {
        sponsorProject: { select: projectSummary },
        upstreamProject: { select: projectSummary },
        downstreamProject: { select: projectSummary },
        triggeredByEvent: {
          select: {
            id: true,
            type: true,
            severity: true,
            title: true,
            version: true,
            occurredAt: true,
          },
        },
        escrowRecords: { orderBy: { createdAt: 'asc' } },
        migrations: {
          orderBy: { createdAt: 'asc' },
          include: { approvals: true },
        },
        executions: { orderBy: { createdAt: 'asc' } },
        milestones: { orderBy: { index: 'asc' } },
      },
    });
    if (!commitment) throw new NotFoundException(`Commitment ${id} not found`);
    return {
      ...commitment,
      milestones: this.withAccounting(
        commitment.milestones,
        commitment.escrowRecords,
      ),
      summary: describeCommitment({
        ...commitment,
        upstreamName: commitment.upstreamProject.name,
        downstreamName: commitment.downstreamProject.name,
      }),
    };
  }

  async getRaw(id: string, db?: Db): Promise<Commitment> {
    const commitment = await (db ?? this.prisma.client).commitment.findUnique({
      where: { id },
    });
    if (!commitment) throw new NotFoundException(`Commitment ${id} not found`);
    return commitment;
  }

  // ─── Lifecycle ──────────────────────────────────────────────────────────

  async activate(id: string, user: AuthUser) {
    const commitment = await this.getRaw(id);
    await this.access.assertCanManage(commitment.sponsorProjectId, user);
    // Re-check references: projects may have been archived since drafting.
    const projects = await this.prisma.client.project.count({
      where: {
        id: {
          in: [
            commitment.sponsorProjectId,
            commitment.upstreamProjectId,
            commitment.downstreamProjectId,
          ],
        },
        status: 'ACTIVE',
      },
    });
    const distinct = new Set([
      commitment.sponsorProjectId,
      commitment.upstreamProjectId,
      commitment.downstreamProjectId,
    ]).size;
    if (projects !== distinct)
      throw new ConflictException(
        'All projects of the commitment must be active',
      );
    return this.prisma.client.$transaction((tx) =>
      this.transition(tx, id, ['DRAFT'], 'ACTIVE', {
        actorId: user.id,
        action: 'commitment.activated',
        data: { activatedAt: new Date() },
      }),
    );
  }

  async cancel(id: string, user: AuthUser) {
    const commitment = await this.getRaw(id);
    await this.access.assertCanManage(commitment.sponsorProjectId, user, {
      requireActive: false,
    });
    if (commitment.onchainId !== null)
      // Escrowed funds are refunded only by the contract; the listener
      // records the cancellation once the sponsor's transaction is final.
      throw new ConflictException(
        'This commitment is registered on-chain: cancel it from the sponsor wallet',
      );
    return this.prisma.client.$transaction((tx) =>
      this.transition(tx, id, ['DRAFT', 'ACTIVE'], 'CANCELLED', {
        actorId: user.id,
        action: 'commitment.cancelled',
        data: { cancelledAt: new Date() },
      }),
    );
  }

  /**
   * The single entry point for status changes. Validates the transition
   * against the state machine and applies it with a compare-and-set update so
   * concurrent writers cannot skip or repeat a step. Records an audit entry.
   */
  async transition(
    db: Db,
    id: string,
    from: CommitmentStatus[],
    to: CommitmentStatus,
    options: TransitionOptions,
  ): Promise<Commitment> {
    for (const status of from) assertTransition(status, to);
    const result = await db.commitment.updateMany({
      where: { id, status: { in: from } },
      data: { ...options.data, status: to },
    });
    if (result.count !== 1) {
      const current = await db.commitment.findUnique({
        where: { id },
        select: { status: true },
      });
      if (!current) throw new NotFoundException(`Commitment ${id} not found`);
      throw new ConflictException(
        `Commitment is ${current.status}; cannot move to ${to}`,
      );
    }
    await this.audit.record(db, {
      actorId: options.actorId,
      action: options.action,
      entityType: 'Commitment',
      entityId: id,
      metadata: { from, to, ...options.metadata },
    });
    return db.commitment.findUniqueOrThrow({ where: { id } });
  }

  /**
   * Expires open milestones past their own deadline, then settles commitments
   * with nothing left open: EXECUTED if a milestone was released, otherwise
   * EXPIRED. For a commitment registered on-chain the registry is
   * authoritative; the listener applies its MilestoneExpired events instead.
   */
  async expireOverdue(actor: AuthUser | null, now = new Date()) {
    const lapsed = await this.prisma.client.milestone.findMany({
      where: {
        status: 'OPEN',
        deadlineAt: { lt: now },
        commitment: { onchainId: null },
      },
      select: { commitmentId: true, index: true },
    });
    for (const m of lapsed) {
      await this.prisma.client.$transaction((tx) =>
        this.expireMilestone(tx, m.commitmentId, m.index, {
          actorId: actor?.id ?? null,
          at: now,
        }),
      );
    }
    // v1 rule, kept: a triggered commitment past its overall deadline expires.
    const overdue = await this.prisma.client.commitment.findMany({
      where: {
        status: { in: ['TRIGGERED', 'MIGRATION_SUBMITTED'] },
        deadlineAt: { lt: now },
      },
      select: { id: true },
    });
    const expired: string[] = [];
    for (const c of overdue) {
      try {
        const settled = await this.prisma.client.$transaction(async (tx) => {
          await tx.milestone.updateMany({
            where: { commitmentId: c.id, status: { in: ['PENDING', 'OPEN'] } },
            data: { status: 'EXPIRED', expiredAt: now },
          });
          return this.settleMilestones(tx, c.id, {
            actorId: actor?.id ?? null,
            reason: 'deadline passed',
          });
        });
        if (settled === 'EXPIRED') expired.push(c.id);
      } catch (error) {
        if (!(error instanceof ConflictException)) throw error;
      }
    }
    return { expired };
  }

  // ─── Milestones ─────────────────────────────────────────────────────────

  /** Opens every pending milestone when the commitment triggers. */
  async openMilestones(db: Db, commitmentId: string, triggeredAt: Date) {
    const pending = await db.milestone.findMany({
      where: { commitmentId, status: 'PENDING' },
    });
    for (const m of pending) {
      await db.milestone.updateMany({
        where: { id: m.id, status: 'PENDING' },
        data: {
          status: 'OPEN',
          deadlineAt: new Date(triggeredAt.getTime() + m.deadlineDays * DAY_MS),
        },
      });
    }
  }

  /**
   * Expires one open milestone (compare-and-set), withdraws migrations still
   * in review for it, then settles the commitment.
   */
  async expireMilestone(
    db: Db,
    commitmentId: string,
    index: number,
    options: { actorId: string | null; at?: Date; txHash?: string },
  ) {
    const updated = await db.milestone.updateMany({
      where: { commitmentId, index, status: { in: ['PENDING', 'OPEN'] } },
      data: { status: 'EXPIRED', expiredAt: options.at ?? new Date() },
    });
    if (updated.count === 0) return null;
    const stale = await db.migrationPR.findMany({
      where: {
        commitmentId,
        milestoneIndex: index,
        reviewStatus: 'PENDING_REVIEW',
      },
      select: { id: true },
    });
    for (const pr of stale) {
      await db.migrationPR.update({
        where: { id: pr.id },
        data: { reviewStatus: 'REJECTED' },
      });
      await this.audit.record(db, {
        actorId: options.actorId,
        action: 'migration.milestone_expired',
        entityType: 'MigrationPR',
        entityId: pr.id,
        metadata: {
          commitmentId,
          milestoneIndex: index,
          txHash: options.txHash ?? null,
        },
      });
    }
    await this.audit.record(db, {
      actorId: options.actorId,
      action: 'milestone.expired',
      entityType: 'Commitment',
      entityId: commitmentId,
      metadata: { milestoneIndex: index, txHash: options.txHash ?? null },
    });
    return this.settleMilestones(db, commitmentId, {
      actorId: options.actorId,
      reason: `milestone ${index} expired`,
      txHash: options.txHash,
    });
  }

  /**
   * Aligns the commitment status with its milestones after one of them
   * settled: EXECUTED once none is open and one was released, EXPIRED once
   * none is open and none was released, and back to TRIGGERED when the
   * milestone under review or approval is no longer open but others are.
   * An EXECUTING commitment is left to the execution hooks.
   */
  async settleMilestones(
    db: Db,
    commitmentId: string,
    options: { actorId: string | null; reason: string; txHash?: string },
  ) {
    const commitment = await db.commitment.findUniqueOrThrow({
      where: { id: commitmentId },
      include: { milestones: { select: { index: true, status: true } } },
    });
    const status = commitment.status;
    if (TERMINAL_STATUSES.includes(status) || status === 'EXECUTING')
      return null;
    if (status === 'DRAFT' || status === 'ACTIVE') return null;
    const outcome = settledOutcome(commitment.milestones.map((m) => m.status));
    const metadata = { reason: options.reason, txHash: options.txHash ?? null };
    if (outcome === 'EXECUTED') {
      await this.transition(db, commitmentId, [status], 'EXECUTED', {
        actorId: options.actorId,
        action: 'commitment.milestones_settled',
        data: { executedAt: new Date() },
        metadata,
      });
      return 'EXECUTED' as const;
    }
    if (outcome === 'EXPIRED') {
      await this.transition(db, commitmentId, [status], 'EXPIRED', {
        actorId: options.actorId,
        action: 'commitment.expired',
        data: { expiredAt: new Date() },
        metadata,
      });
      return 'EXPIRED' as const;
    }
    if (status === 'MIGRATION_SUBMITTED' || status === 'APPROVED') {
      const inFlight = await db.migrationPR.count({
        where: {
          commitmentId,
          reviewStatus:
            status === 'MIGRATION_SUBMITTED' ? 'PENDING_REVIEW' : 'APPROVED',
          executions:
            status === 'APPROVED'
              ? { some: { status: { in: ['PENDING', 'SUBMITTED'] } } }
              : undefined,
        },
      });
      if (inFlight === 0) {
        await this.transition(db, commitmentId, [status], 'TRIGGERED', {
          actorId: options.actorId,
          action: 'commitment.milestone_reopened',
          metadata,
        });
        return 'TRIGGERED' as const;
      }
    }
    return null;
  }

  /**
   * Per-milestone released and refunded amounts from confirmed escrow
   * records only, with the remaining allocation.
   */
  withAccounting<
    M extends { index: number; amount: Prisma.Decimal; status: string },
  >(
    milestones: M[],
    records: {
      type: string;
      status: string;
      amount: Prisma.Decimal;
      milestoneIndex: number | null;
    }[],
  ) {
    return milestones.map((m) => {
      const sum = (type: string) =>
        records
          .filter(
            (r) =>
              r.status === 'CONFIRMED' &&
              r.type === type &&
              r.milestoneIndex === m.index,
          )
          .reduce((acc, r) => acc.plus(r.amount), new Prisma.Decimal(0));
      const released = sum('RELEASE');
      const refunded = sum('REFUND');
      return {
        ...m,
        releasedAmount: released.toFixed(),
        refundedAmount: refunded.toFixed(),
        /** Allocation not yet released or refunded. */
        remainingAmount: m.amount.minus(released).minus(refunded).toFixed(),
      };
    });
  }

  assertSponsorAccess(commitment: Commitment, user: AuthUser) {
    return this.access
      .assertCanManage(commitment.sponsorProjectId, user, {
        requireActive: false,
      })
      .catch((error) => {
        if (error instanceof ForbiddenException)
          throw new ForbiddenException(
            'Only sponsor project maintainers can do this',
          );
        throw error;
      });
  }
}
