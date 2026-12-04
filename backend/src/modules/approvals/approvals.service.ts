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
import { AuditService, type Db } from '../../common/audit/audit.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ReleaseSignaturesService } from '../blockchain/release-signatures.service.js';
import { CommitmentsService } from '../commitments/commitments.service.js';
import { ExecutionsService } from '../executions/executions.service.js';
import { MigrationsService } from '../migrations/migrations.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { ProjectAccessService } from '../projects/project-access.service.js';

export interface ReviewDto {
  decision: ApprovalDecision;
  comment?: string;
  /**
   * EIP-712 ReleaseApproval signature. Required to APPROVE a commitment that
   * is registered on-chain: the EscrowManager pays only against signatures.
   */
  releaseSignature?: string;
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
    private readonly releaseSignatures: ReleaseSignaturesService,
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
          requiresReleaseSignature: false,
        };
      }
      const milestone = await this.milestoneOf(migration);
      if (milestone.status !== 'OPEN')
        return {
          canReview: false,
          asProjectId,
          reason: `Milestone ${milestone.index + 1} is ${milestone.status}`,
          requiresReleaseSignature: false,
        };
      const requiresReleaseSignature = this.releaseSignatures.isLinked(commitment);
      if (requiresReleaseSignature) {
        try {
          this.releaseSignatures.assertSignable(commitment);
        } catch (error) {
          if (error instanceof ConflictException)
            return { canReview: false, asProjectId, reason: error.message, requiresReleaseSignature };
          throw error;
        }
        if (!commitment.onchainApprovers.includes(user.walletAddress.toLowerCase()))
          return {
            canReview: false,
            asProjectId,
            reason: 'Your wallet is not one of the approvers registered on-chain for this commitment',
            requiresReleaseSignature,
          };
      }
      return { canReview: true, asProjectId, reason: null, requiresReleaseSignature };
    } catch (error) {
      if (error instanceof ForbiddenException) {
        return {
          canReview: false,
          asProjectId: null,
          reason: error.message,
          requiresReleaseSignature: false,
        };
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
    const milestone = await this.milestoneOf(migration);
    if (milestone.status !== 'OPEN')
      throw new ConflictException(
        `Milestone ${milestone.index + 1} is ${milestone.status}; it is not open for review`,
      );
    const onchain = this.releaseSignatures.isLinked(commitment);
    if (onchain && dto.decision === 'APPROVE') {
      if (!dto.releaseSignature)
        throw new BadRequestException(
          'This commitment is registered on-chain: sign the release approval in your wallet (releaseSignature) to approve',
        );
      this.releaseSignatures.assertSignable(commitment);
    } else if (dto.releaseSignature) {
      throw new BadRequestException('releaseSignature is only accepted with an APPROVE decision on an on-chain commitment');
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
      if (onchain && dto.decision === 'APPROVE') {
        // Verified against the approver's wallet; rolls back the approval if invalid.
        await this.releaseSignatures.verifyAndStore(tx, {
          commitment,
          migrationPrId,
          user,
          signature: dto.releaseSignature!,
        });
      } else if (onchain) {
        // A changed decision withdraws an earlier release signature.
        await tx.releaseSignature.deleteMany({
          where: { migrationPrId, approverId: user.id },
        });
      }
      await this.audit.record(tx, {
        actorId: user.id,
        action: `migration.review.${dto.decision.toLowerCase()}`,
        entityType: 'Approval',
        entityId: approval.id,
        metadata: {
          migrationPrId,
          commitmentId: commitment.id,
          milestoneIndex: locked.milestoneIndex,
          approverProjectId,
          headSha: locked.headSha,
        },
      });

      let execution = null;
      if (dto.decision === 'APPROVE') {
        execution = await this.applyQuorum(tx, migrationPrId, commitment, user.id);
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

  /**
   * Records a release signature for an approval given earlier (before the
   * commitment was registered on-chain), then re-checks the quorum.
   */
  async addReleaseSignature(migrationPrId: string, signature: string, user: AuthUser) {
    const migration = await this.migrations.getRaw(migrationPrId);
    const commitment = await this.commitments.getRaw(migration.commitmentId);
    await this.authorizeReviewer(migration, commitment, user);
    this.releaseSignatures.assertSignable(commitment);
    return this.prisma.client.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "MigrationPR" WHERE id = ${migrationPrId}::uuid FOR UPDATE`;
      const approval = await tx.approval.findUnique({
        where: { migrationPrId_approverId: { migrationPrId, approverId: user.id } },
      });
      if (approval?.decision !== 'APPROVE')
        throw new ForbiddenException('Approve the migration before signing its release');
      const stored = await this.releaseSignatures.verifyAndStore(tx, {
        commitment,
        migrationPrId,
        user,
        signature,
      });
      const locked = await tx.migrationPR.findUniqueOrThrow({ where: { id: migrationPrId } });
      const execution =
        locked.reviewStatus === 'PENDING_REVIEW'
          ? await this.applyQuorum(tx, migrationPrId, commitment, user.id)
          : null;
      return {
        signature: { id: stored.id, signer: stored.signer, deadline: stored.deadline },
        execution,
      };
    });
  }

  /**
   * Approves the migration once enough reviewers approved. For a commitment
   * registered on-chain only approvals backed by a verified release signature
   * count, because only those can settle on-chain.
   */
  private async applyQuorum(
    tx: Db,
    migrationPrId: string,
    commitment: Commitment,
    actorId: string,
  ) {
    const onchain = this.releaseSignatures.isLinked(commitment);
    const approvals = onchain
      ? await tx.approval.count({
          where: {
            migrationPrId,
            decision: 'APPROVE',
            approver: { releaseSignatures: { some: { migrationPrId } } },
          },
        })
      : await tx.approval.count({ where: { migrationPrId, decision: 'APPROVE' } });
    const pr = await tx.migrationPR.findUniqueOrThrow({ where: { id: migrationPrId } });
    const milestone = await tx.milestone.findUniqueOrThrow({
      where: { commitmentId_index: { commitmentId: commitment.id, index: pr.milestoneIndex } },
    });
    if (approvals < milestone.requiredApprovals) return null;
    await tx.migrationPR.update({
      where: { id: migrationPrId },
      data: { reviewStatus: 'APPROVED' },
    });
    await this.commitments.transition(tx, commitment.id, ['MIGRATION_SUBMITTED'], 'APPROVED', {
      actorId,
      action: 'commitment.approved',
      data: { approvedAt: new Date() },
      metadata: { migrationPrId, milestoneIndex: milestone.index, approvals, signed: onchain },
    });
    const execution = await this.executions.createPending(tx, commitment, migrationPrId, actorId, milestone);
    await this.notifications.notify(
      tx,
      await this.access.maintainerUserIds(
        [commitment.downstreamProjectId, commitment.sponsorProjectId],
        tx,
      ),
      {
        type: 'COMMITMENT_APPROVED',
        title: `Migration approved: ${commitment.title}`,
        body: onchain
          ? `The migration received ${approvals} signed approval(s). The release can now be submitted on-chain.`
          : `The migration received ${approvals} approval(s). Execution is pending on-chain settlement.`,
        entityType: 'Commitment',
        entityId: commitment.id,
      },
      actorId,
    );
    return execution;
  }

  private async milestoneOf(migration: MigrationPR) {
    return this.prisma.client.milestone.findUniqueOrThrow({
      where: {
        commitmentId_index: { commitmentId: migration.commitmentId, index: migration.milestoneIndex },
      },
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
