import {
  BadRequestException,
  ConflictException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Project } from '../../generated/prisma/client.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { AuditService } from '../../common/audit/audit.service.js';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { GithubService } from '../github-integration/github.service.js';
import { ProjectAccessService } from './project-access.service.js';

/** File a maintainer commits to prove they can write to the repository. */
export const OWNERSHIP_FILE = '.nexora-verify';

export type RepositoryCheck =
  | {
      status: 'FOUND';
      githubRepoId: bigint;
      fullName: string;
      private: boolean;
      archived: boolean;
      defaultBranch: string;
      detail: string;
    }
  | { status: 'NOT_FOUND' | 'UNAVAILABLE'; detail: string };

/** The proof line a project's ownership file must contain. */
export function ownershipToken(projectId: string): string {
  return `nexora-project=${projectId}`;
}

/**
 * Checks a project's GitHub repository, in three distinct steps:
 *
 * 1. **Exists / accessible** — GitHub's API returns the repository (FOUND),
 *    with its numeric id, visibility, default branch and archived flag.
 *    404 (NOT_FOUND) means it does not exist *or* is private and the
 *    server's token cannot read it: GitHub does not tell these apart.
 *    Network errors and rate limits are UNAVAILABLE, never NOT_FOUND.
 * 2. **Controlled** — ownership is VERIFIED only on evidence that someone
 *    with write or admin access acted for this NEXORA project: a committed
 *    `.nexora-verify` file naming the project (REPOSITORY_FILE: write
 *    access), or a delivery signed with the project's webhook secret
 *    (SIGNED_WEBHOOK: installing a webhook needs admin access).
 *
 * The server's GITHUB_TOKEN only raises rate limits and lets it read private
 * repositories; what that token may do says nothing about the NEXORA user,
 * so it is never used as ownership evidence.
 */
@Injectable()
export class RepositoryVerificationService {
  private readonly required: boolean;

  constructor(
    private readonly prisma: PrismaService,
    private readonly github: GithubService,
    private readonly access: ProjectAccessService,
    private readonly audit: AuditService,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.required = config.get('GITHUB_REQUIRE_REPOSITORY', { infer: true });
  }

  /** Looks the repository up on GitHub. Never throws. */
  async check(owner: string, repo: string): Promise<RepositoryCheck> {
    const result = await this.github.fetchRepository(owner, repo);
    if (result.ok) {
      const r = result.data;
      if (r.id === undefined || !r.defaultBranch)
        return {
          status: 'UNAVAILABLE',
          detail: 'GitHub returned incomplete repository metadata',
        };
      const visibility = r.private
        ? 'private (readable with the server token)'
        : 'public';
      return {
        status: 'FOUND',
        githubRepoId: BigInt(r.id),
        fullName: r.fullName.toLowerCase(),
        private: Boolean(r.private),
        archived: r.archived,
        defaultBranch: r.defaultBranch,
        detail: `Exists on GitHub; ${visibility}${r.archived ? '; archived' : ''}; default branch ${r.defaultBranch}`,
      };
    }
    if (result.status === 404)
      return {
        status: 'NOT_FOUND',
        detail: this.github.authenticated
          ? 'GitHub has no such repository, or the server token cannot read it'
          : 'GitHub has no such public repository (a private one cannot be read without a server token)',
      };
    return {
      status: 'UNAVAILABLE',
      detail: `Could not check the repository: ${result.error}`,
    };
  }

  /**
   * Check before registration. Rejects a repository that GitHub reports under
   * another name (renamed or transferred), and, with
   * GITHUB_REQUIRE_REPOSITORY=true, one GitHub cannot find.
   */
  async checkForRegistration(
    owner: string,
    repo: string,
  ): Promise<RepositoryCheck> {
    const check = await this.check(owner, repo);
    const requested = `${owner}/${repo}`.toLowerCase();
    if (check.status === 'FOUND' && check.fullName !== requested)
      throw new ConflictException(
        `${requested} is now ${check.fullName} on GitHub; register https://github.com/${check.fullName} instead`,
      );
    if (this.required && check.status === 'NOT_FOUND')
      throw new BadRequestException(
        `Repository ${requested} was not found on GitHub. ${check.detail}.`,
      );
    if (this.required && check.status === 'UNAVAILABLE')
      throw new ServiceUnavailableException(check.detail);
    return check;
  }

  /** Prisma fields for a check result (FOUND overwrites the stored metadata). */
  fields(check: RepositoryCheck) {
    const base = {
      repositoryStatus: check.status,
      repositoryCheckedAt: new Date(),
      repositoryDetail: check.detail.slice(0, 500),
    };
    if (check.status !== 'FOUND') return base;
    return {
      ...base,
      githubRepoId: check.githubRepoId,
      repositoryPrivate: check.private,
      repositoryArchived: check.archived,
      defaultBranch: check.defaultBranch,
    };
  }

  /** Re-check a registered project's repository (maintainers). */
  async recheck(projectId: string, user: AuthUser) {
    const project = await this.access.assertCanManage(projectId, user, {
      requireActive: false,
    });
    const check = await this.check(project.githubOwner, project.githubRepo);
    if (check.status === 'FOUND') {
      if (check.fullName !== project.githubFullName)
        throw new ConflictException(
          `${project.githubFullName} is now ${check.fullName} on GitHub; the project's repository identity no longer matches`,
        );
      if (
        project.githubRepoId !== null &&
        project.githubRepoId !== check.githubRepoId
      )
        throw new ConflictException(
          `${project.githubFullName} is a different GitHub repository (id ${check.githubRepoId}) than the one registered (id ${project.githubRepoId}); it was deleted and recreated`,
        );
    }
    return this.prisma.client.$transaction(async (tx) => {
      const updated = await tx.project.update({
        where: { id: project.id },
        data: this.fields(check),
      });
      await this.audit.record(tx, {
        actorId: user.id,
        action: 'project.repository_checked',
        entityType: 'Project',
        entityId: project.id,
        metadata: { status: check.status, detail: check.detail },
      });
      return this.summary(updated);
    });
  }

  /**
   * Ownership proof by file: `.nexora-verify` on the default branch must
   * contain `nexora-project=<projectId>`. Only someone with write access to
   * the repository can put it there.
   */
  async verifyByFile(projectId: string, user: AuthUser) {
    const project = await this.access.assertCanManage(projectId, user);
    const check = await this.check(project.githubOwner, project.githubRepo);
    if (check.status !== 'FOUND')
      throw check.status === 'UNAVAILABLE'
        ? new ServiceUnavailableException(check.detail)
        : new BadRequestException(`Cannot verify control: ${check.detail}.`);
    if (
      check.fullName !== project.githubFullName ||
      (project.githubRepoId !== null &&
        project.githubRepoId !== check.githubRepoId)
    )
      throw new ConflictException(
        'The repository on GitHub no longer matches the registered one; re-check the repository first',
      );
    const file = await this.github.fetchFile(
      project.githubOwner,
      project.githubRepo,
      OWNERSHIP_FILE,
      check.defaultBranch,
    );
    if (!file.ok) {
      if (file.status === 404)
        throw new BadRequestException(
          `${OWNERSHIP_FILE} was not found on ${check.defaultBranch}. Commit it with the line "${ownershipToken(project.id)}".`,
        );
      throw new ServiceUnavailableException(
        `Could not read ${OWNERSHIP_FILE}: ${file.error}`,
      );
    }
    const lines = file.data.split(/\r?\n/).map((l) => l.trim());
    if (!lines.includes(ownershipToken(project.id)))
      throw new BadRequestException(
        `${OWNERSHIP_FILE} on ${check.defaultBranch} does not contain the line "${ownershipToken(project.id)}"`,
      );
    return this.prisma.client.$transaction(async (tx) => {
      const updated = await tx.project.update({
        where: { id: project.id },
        data: {
          ...this.fields(check),
          ownershipStatus: 'VERIFIED',
          ownershipMethod: 'REPOSITORY_FILE',
          ownershipVerifiedAt: new Date(),
          ownershipDetail: `${OWNERSHIP_FILE} on ${check.defaultBranch} names this project: someone with write access committed it`,
        },
      });
      await this.audit.record(tx, {
        actorId: user.id,
        action: 'project.ownership_verified',
        entityType: 'Project',
        entityId: project.id,
        metadata: {
          method: 'REPOSITORY_FILE',
          branch: check.defaultBranch,
          githubRepoId: check.githubRepoId.toString(),
        },
      });
      return this.summary(updated);
    });
  }

  /** Instructions for the maintainer, plus the current state. */
  async status(projectId: string, user: AuthUser) {
    const project = await this.access.assertCanManage(projectId, user, {
      requireActive: false,
    });
    return {
      ...this.summary(project),
      instructions: {
        file: OWNERSHIP_FILE,
        line: ownershipToken(project.id),
        branch: project.defaultBranch,
      },
    };
  }

  summary(p: Project) {
    return {
      projectId: p.id,
      repository: {
        status: p.repositoryStatus,
        githubRepoId: p.githubRepoId?.toString() ?? null,
        private: p.repositoryPrivate,
        archived: p.repositoryArchived,
        defaultBranch: p.defaultBranch,
        checkedAt: p.repositoryCheckedAt,
        detail: p.repositoryDetail,
      },
      ownership: {
        status: p.ownershipStatus,
        method: p.ownershipMethod,
        verifiedAt: p.ownershipVerifiedAt,
        detail: p.ownershipDetail,
      },
    };
  }
}
