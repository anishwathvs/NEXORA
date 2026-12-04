import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import type {
  ApprovalDecision,
  Commitment,
  MigrationPR,
} from '../../generated/prisma/client.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { AuditService } from '../../common/audit/audit.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { CommitmentsService } from '../commitments/commitments.service.js';
import { ExecutionsService } from '../executions/executions.service.js';
import { MigrationsService } from '../migrations/migrations.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { ProjectAccessService } from '../projects/project-access.service.js';

export interface ReviewDto {
  decision: ApprovalDecision;
  comment?: string;
}

/**
 * Maintainer review of migration PRs.
 *
 * Authorised reviewers are maintainers of the commitment's upstream or
 * sponsor project. Platform admins get no bypass, the submitter cannot review
 * their own PR, and maintainers of the downstream project cannot review its
 * migration (conflict of interest).
 */
@Injectable()
export class ApprovalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly migrations: MigrationsService,
    private readonly commitments: CommitmentsService,
    private readonly executions: ExecutionsService,
    private readonly access: ProjectAccessService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
  ) {}

  /** Returns the project that authorises `user` to review, or throws 403. */
  async authorizeReviewer(
    migration: MigrationPR,
    commitment: Commitment,
    user: AuthUser,
  ): Promise<string> {
    if (migration.submittedById === user.id)
      throw new ForbiddenException('You cannot review your own submission');
    if (
      await this.access.isMaintainer(commitment.downstreamProjectId, user.id)
    ) {
      throw new ForbiddenException(
        'Maintainers of the downstream project cannot review its migration',
      );
    }
    for (const projectId of [
      commitment.upstreamProjectId,
      commitment.sponsorProjectId,
    ]) {
      if (await this.access.isMaintainer(projectId, user.id)) return projectId;
    }
    throw new ForbiddenException(
      'Only maintainers of the upstream or sponsor project can review this migration',
    );
  }

  /**
   * Read-only check used by the UI to decide whether to show review actions.
   * The POST endpoint enforces the same rules independently.
   */
  async eligibility(migrationPrId: string, user: AuthUser) {
    const migration = await this.migrations.getRaw(migrationPrId);
    const commitment = await this.commitments.getRaw(migration.commitmentId);
    try {
      const asProjectId = await this.authorizeReviewer(migration, commitment, user);
      if (migration.reviewStatus !== 'PENDING_REVIEW' || commitment.status !== 'MIGRATION_SUBMITTED') {
        return {
          canReview: false,
          asProjectId,
          reason: `Migration is ${migration.reviewStatus} and commitment is ${commitment.status}; it is not open for review`,
        };
      }
      return { canReview: true, asProjectId, reason: null };
    } catch (error) {
      if (error instanceof ForbiddenException) {
        return { canReview: false, asProjectId: null, reason: error.message };
      }
      throw error;
    }
  }

  async review(migrationPrId: string, dto: ReviewDto, user: AuthUser) {
    const migration = await this.migrations.getRaw(migrationPrId);
    const commitment = await this.commitments.getRaw(migration.commitmentId);
    const approverProjectId = await this.authorizeReviewer(
      migration,
      commitment,
      user,
    );

    if (dto.decision !== 'APPROVE' && !dto.comment) {
      throw new BadRequestException(
        'A comment is required when requesting changes or rejecting',
      );
    }
    if (
      migration.reviewStatus !== 'PENDING_REVIEW' ||
      commitment.status !== 'MIGRATION_SUBMITTED'
    ) {
      throw new ConflictException(
        `Migration is ${migration.reviewStatus} and commitment is ${commitment.status}; it is not open for review`,
      );
    }

    return this.prisma.client.$transaction(async (tx) => {
      // Lock the PR row so concurrent reviews are counted serially.
      await tx.$queryRaw`SELECT id FROM "MigrationPR" WHERE id = ${migrationPrId}::uuid FOR UPDATE`;
      const locked = await tx.migrationPR.findUniqueOrThrow({
        where: { id: migrationPrId },
      });
      if (locked.reviewStatus !== 'PENDING_REVIEW')
        throw new ConflictException(`Migration is ${locked.reviewStatus}`);

      const approval = await tx.approval.upsert({
        where: {
          migrationPrId_approverId: { migrationPrId, approverId: user.id },
        },
        create: {
          migrationPrId,
          approverId: user.id,
          approverProjectId,
          decision: dto.decision,
          comment: dto.comment,
        },
        update: {
          decision: dto.decision,
          comment: dto.comment,
          approverProjectId,
        },
      });
      await this.audit.record(tx, {
        actorId: user.id,
        action: `migration.review.${dto.decision.toLowerCase()}`,
        entityType: 'Approval',
        entityId: approval.id,
        metadata: {
          migrationPrId,
          commitmentId: commitment.id,
          approverProjectId,
          headSha: locked.headSha,
        },
      });

      let execution = null;
      if (dto.decision === 'APPROVE') {
        const approvals = await tx.approval.count({
          where: { migrationPrId, decision: 'APPROVE' },
        });
        if (approvals >= commitment.requiredApprovals) {
          await tx.migrationPR.update({
            where: { id: migrationPrId },
            data: { reviewStatus: 'APPROVED' },
          });
          await this.commitments.transition(
            tx,
            commitment.id,
            ['MIGRATION_SUBMITTED'],
            'APPROVED',
            {
              actorId: user.id,
              action: 'commitment.approved',
              data: { approvedAt: new Date() },
              metadata: { migrationPrId, approvals },
            },
          );
          execution = await this.executions.createPending(
            tx,
            commitment,
            migrationPrId,
            user.id,
          );
          await this.notifications.notify(
            tx,
            await this.access.maintainerUserIds(
              [commitment.downstreamProjectId, commitment.sponsorProjectId],
              tx,
            ),
            {
              type: 'COMMITMENT_APPROVED',
              title: `Migration approved: ${commitment.title}`,
              body: `The migration received ${approvals} approval(s). Execution is pending on-chain settlement.`,
              entityType: 'Commitment',
              entityId: commitment.id,
            },
            user.id,
          );
        }
      } else {
        await tx.migrationPR.update({
          where: { id: migrationPrId },
          data: {
            reviewStatus:
              dto.decision === 'REJECT' ? 'REJECTED' : 'CHANGES_REQUESTED',
          },
        });
        // Re-open the commitment so the downstream project can (re)submit before the deadline.
        await this.commitments.transition(
          tx,
          commitment.id,
          ['MIGRATION_SUBMITTED'],
          'TRIGGERED',
          {
            actorId: user.id,
            action:
              dto.decision === 'REJECT'
                ? 'commitment.migration_rejected'
                : 'commitment.changes_requested',
            metadata: { migrationPrId },
          },
        );
        await this.notifications.notify(
          tx,
          await this.access.maintainerUserIds(
            [commitment.downstreamProjectId],
            tx,
          ),
          {
            type: 'MIGRATION_REVIEWED',
            title:
              dto.decision === 'REJECT'
                ? 'Migration rejected'
                : 'Changes requested on migration',
            body: dto.comment ?? '',
            entityType: 'MigrationPR',
            entityId: migrationPrId,
          },
        );
      }

      const updated = await tx.migrationPR.findUniqueOrThrow({
        where: { id: migrationPrId },
      });
      return { approval, migration: updated, execution };
    });
  }

  async list(migrationPrId: string) {
    await this.migrations.getRaw(migrationPrId);
    return this.prisma.client.approval.findMany({
      where: { migrationPrId },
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
    });
  }
}
