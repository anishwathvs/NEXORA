import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { AuditService } from '../../common/audit/audit.service.js';
import type { Page } from '../../common/validation/schemas.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { CommitmentsService } from '../commitments/commitments.service.js';
import {
  GithubService,
  type FetchResult,
  type PullRequestMetadata,
} from '../github-integration/github.service.js';
import { parsePullRequestUrl } from '../github-integration/github-urls.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { ProjectAccessService } from '../projects/project-access.service.js';

export interface SubmitMigrationDto {
  prUrl: string;
  title?: string;
  notes?: string;
  milestoneIndex?: number;
}

function metadataFields(result: FetchResult<PullRequestMetadata>) {
  const now = new Date();
  if (!result.ok) {
    return {
      metadataStatus: 'UNAVAILABLE' as const,
      metadataError: result.error.slice(0, 500),
      metadataFetchedAt: now,
    };
  }
  const m = result.data;
  return {
    metadataStatus: 'FETCHED' as const,
    metadataError: null,
    metadataFetchedAt: now,
    prState: m.state,
    merged: m.merged,
    mergedAt: m.mergedAt ? new Date(m.mergedAt) : null,
    headSha: m.headSha,
    githubAuthor: m.author,
    metadata: m as unknown as Prisma.InputJsonValue,
  };
}

/**
 * Migration evidence: GitHub pull requests submitted by downstream
 * maintainers for a triggered commitment, enriched with whatever PR metadata
 * the GitHub API returns.
 */
@Injectable()
export class MigrationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly commitments: CommitmentsService,
    private readonly access: ProjectAccessService,
    private readonly github: GithubService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
  ) {}

  async submit(commitmentId: string, dto: SubmitMigrationDto, user: AuthUser) {
    const commitment = await this.commitments.getRaw(commitmentId);
    const downstream = await this.access.getProject(
      commitment.downstreamProjectId,
    );
    if (!(await this.access.isMaintainer(downstream.id, user.id))) {
      throw new ForbiddenException(
        `Only maintainers of ${downstream.githubFullName} can submit its migration`,
      );
    }

    if (commitment.status === 'MIGRATION_SUBMITTED') {
      throw new ConflictException(
        'A migration is already under review for this commitment',
      );
    }
    if (commitment.status !== 'TRIGGERED') {
      throw new ConflictException(
        `Commitment is ${commitment.status}; migrations can only be submitted once it is TRIGGERED`,
      );
    }
    const milestones = await this.prisma.client.milestone.findMany({
      where: { commitmentId },
      orderBy: { index: 'asc' },
    });
    const milestone =
      dto.milestoneIndex === undefined
        ? milestones.find((m) => m.status === 'OPEN')
        : milestones.find((m) => m.index === dto.milestoneIndex);
    if (!milestone)
      throw new BadRequestException(
        dto.milestoneIndex === undefined
          ? 'The commitment has no open milestone'
          : `The commitment has no milestone ${dto.milestoneIndex + 1}`,
      );
    if (milestone.status !== 'OPEN')
      throw new ConflictException(
        `Milestone ${milestone.index + 1} is ${milestone.status}; migrations can only be submitted for an open milestone`,
      );
    const deadline = milestone.deadlineAt ?? commitment.deadlineAt;
    if (deadline && deadline.getTime() < Date.now()) {
      await this.prisma.client.$transaction((tx) =>
        this.commitments.expireMilestone(tx, commitment.id, milestone.index, {
          actorId: user.id,
        }),
      );
      throw new ConflictException(
        milestones.length === 1
          ? 'The migration deadline has passed; the commitment has expired'
          : `The deadline of milestone ${milestone.index + 1} has passed; it has expired`,
      );
    }

    const pr = parsePullRequestUrl(dto.prUrl);
    if (!pr)
      throw new BadRequestException(
        'prUrl must be a GitHub pull request URL such as https://github.com/owner/repo/pull/123',
      );
    if (pr.fullName !== downstream.githubFullName) {
      throw new BadRequestException(
        `The pull request must belong to ${downstream.githubFullName}, not ${pr.fullName}`,
      );
    }

    const existing = await this.prisma.client.migrationPR.findUnique({
      where: { commitmentId_prUrl: { commitmentId, prUrl: pr.prUrl } },
      include: { approvals: true },
    });
    if (existing && existing.reviewStatus !== 'CHANGES_REQUESTED') {
      throw new ConflictException(
        `This pull request was already submitted and is ${existing.reviewStatus}`,
      );
    }

    // Network call outside the transaction; failures are stored, not thrown.
    const metadata = metadataFields(
      await this.github.fetchPullRequest(pr.owner, pr.repo, pr.number),
    );

    const migration = await this.prisma.client.$transaction(async (tx) => {
      let saved;
      if (existing) {
        // Resubmission after "changes requested": earlier reviews no longer
        // apply to the updated code. They are kept in the audit trail.
        await tx.approval.deleteMany({ where: { migrationPrId: existing.id } });
        saved = await tx.migrationPR.update({
          where: { id: existing.id },
          data: {
            reviewStatus: 'PENDING_REVIEW',
            milestoneIndex: milestone.index,
            title: dto.title ?? existing.title,
            notes: dto.notes ?? existing.notes,
            ...metadata,
          },
        });
        await this.audit.record(tx, {
          actorId: user.id,
          action: 'migration.resubmitted',
          entityType: 'MigrationPR',
          entityId: saved.id,
          metadata: {
            clearedApprovals: existing.approvals.map((a) => ({
              approverId: a.approverId,
              decision: a.decision,
            })),
          },
        });
      } else {
        saved = await tx.migrationPR.create({
          data: {
            commitmentId,
            projectId: downstream.id,
            submittedById: user.id,
            prUrl: pr.prUrl,
            repositoryFullName: pr.fullName,
            prNumber: pr.number,
            milestoneIndex: milestone.index,
            title:
              dto.title ??
              (metadata.metadataStatus === 'FETCHED'
                ? (
                    metadata.metadata as unknown as PullRequestMetadata
                  ).title.slice(0, 300)
                : null),
            notes: dto.notes,
            ...metadata,
          },
        });
        await this.audit.record(tx, {
          actorId: user.id,
          action: 'migration.submitted',
          entityType: 'MigrationPR',
          entityId: saved.id,
          metadata: {
            commitmentId,
            milestoneIndex: milestone.index,
            prUrl: pr.prUrl,
            metadataStatus: metadata.metadataStatus,
          },
        });
      }
      await this.commitments.transition(
        tx,
        commitmentId,
        ['TRIGGERED'],
        'MIGRATION_SUBMITTED',
        {
          actorId: user.id,
          action: 'commitment.migration_submitted',
          metadata: { migrationPrId: saved.id, milestoneIndex: milestone.index },
        },
      );
      const reviewers = await this.access.maintainerUserIds(
        [commitment.upstreamProjectId, commitment.sponsorProjectId],
        tx,
      );
      await this.notifications.notify(
        tx,
        reviewers,
        {
          type: 'MIGRATION_SUBMITTED',
          title: `Migration PR submitted: ${commitment.title}`,
          body:
            milestones.length > 1
              ? `${downstream.githubFullName} submitted ${pr.prUrl} for milestone ${milestone.index + 1} (${milestone.title}).`
              : `${downstream.githubFullName} submitted ${pr.prUrl} for review.`,
          entityType: 'MigrationPR',
          entityId: saved.id,
        },
        user.id,
      );
      return saved;
    });
    return migration;
  }

  async refreshMetadata(id: string, user: AuthUser) {
    const migration = await this.getRaw(id);
    const commitment = await this.commitments.getRaw(migration.commitmentId);
    const allowed =
      user.role === 'ADMIN' ||
      (await this.access.isMaintainer(
        commitment.downstreamProjectId,
        user.id,
      )) ||
      (await this.access.isMaintainer(commitment.upstreamProjectId, user.id)) ||
      (await this.access.isMaintainer(commitment.sponsorProjectId, user.id));
    if (!allowed)
      throw new ForbiddenException(
        'Only maintainers involved in this commitment can refresh PR metadata',
      );
    const pr = parsePullRequestUrl(migration.prUrl)!;
    const metadata = metadataFields(
      await this.github.fetchPullRequest(pr.owner, pr.repo, pr.number),
    );
    return this.prisma.client.migrationPR.update({
      where: { id },
      data: metadata,
    });
  }

  async list(query: {
    commitmentId?: string;
    projectId?: string;
    reviewStatus?:
      'PENDING_REVIEW' | 'CHANGES_REQUESTED' | 'APPROVED' | 'REJECTED';
    reviewable?: boolean;
    mine?: boolean;
    skip: number;
    take: number;
  }, user: AuthUser): Promise<Page<unknown>> {
    const db = this.prisma.client;
    const filters: Prisma.MigrationPRWhereInput[] = [];
    if (query.reviewable || query.mine) {
      const maintained = (
        await db.maintainer.findMany({ where: { userId: user.id }, select: { projectId: true } })
      ).map((m) => m.projectId);
      if (query.reviewable) {
        // Mirrors ApprovalsService.authorizeReviewer: upstream or sponsor
        // maintainers who are not downstream maintainers or the submitter.
        filters.push({
          reviewStatus: 'PENDING_REVIEW',
          submittedById: { not: user.id },
          commitment: {
            status: 'MIGRATION_SUBMITTED',
            downstreamProjectId: { notIn: maintained },
            OR: [{ upstreamProjectId: { in: maintained } }, { sponsorProjectId: { in: maintained } }],
          },
        });
      }
      if (query.mine) {
        filters.push({ OR: [{ submittedById: user.id }, { projectId: { in: maintained } }] });
      }
    }
    const where: Prisma.MigrationPRWhereInput = {
      AND: filters,
      ...(query.commitmentId ? { commitmentId: query.commitmentId } : {}),
      ...(query.projectId ? { projectId: query.projectId } : {}),
      ...(query.reviewStatus ? { reviewStatus: query.reviewStatus } : {}),
    };
    const [items, total] = await db.$transaction([
      db.migrationPR.findMany({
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
              requiredApprovals: true,
              deadlineAt: true,
              milestones: {
                orderBy: { index: 'asc' },
                select: { index: true, title: true, amount: true, requiredApprovals: true, status: true, deadlineAt: true },
              },
            },
          },
          _count: { select: { approvals: true } },
        },
      }),
      db.migrationPR.count({ where }),
    ]);
    return { items, total, skip: query.skip, take: query.take };
  }

  async get(id: string) {
    const migration = await this.prisma.client.migrationPR.findUnique({
      where: { id },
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
        commitment: {
          select: {
            id: true,
            title: true,
            status: true,
            requiredApprovals: true,
            milestones: {
              orderBy: { index: 'asc' },
              select: { index: true, title: true, amount: true, requiredApprovals: true, status: true, deadlineAt: true },
            },
          },
        },
      },
    });
    if (!migration) throw new NotFoundException(`Migration ${id} not found`);
    return migration;
  }

  async getRaw(id: string) {
    const migration = await this.prisma.client.migrationPR.findUnique({
      where: { id },
    });
    if (!migration) throw new NotFoundException(`Migration ${id} not found`);
    return migration;
  }
}
