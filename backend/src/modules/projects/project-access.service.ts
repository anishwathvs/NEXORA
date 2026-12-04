import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { MaintainerRole, Project } from '../../generated/prisma/client.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import type { Db } from '../../common/audit/audit.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';

export interface AccessOptions {
  /** Require the OWNER role rather than any maintainer. */
  ownerOnly?: boolean;
  /** Let platform admins through without maintainership (default true). */
  allowAdmin?: boolean;
  /** Reject archived projects (default true). */
  requireActive?: boolean;
}

/**
 * Project-scoped authorisation. Platform roles live on User; project roles
 * live on Maintainer. Every mutating service checks access through here.
 */
@Injectable()
export class ProjectAccessService {
  constructor(private readonly prisma: PrismaService) {}

  private db(db?: Db): Db {
    return db ?? this.prisma.client;
  }

  async getProject(projectId: string, db?: Db): Promise<Project> {
    const project = await this.db(db).project.findUnique({
      where: { id: projectId },
    });
    if (!project) throw new NotFoundException(`Project ${projectId} not found`);
    return project;
  }

  async getRole(
    projectId: string,
    userId: string,
    db?: Db,
  ): Promise<MaintainerRole | null> {
    const membership = await this.db(db).maintainer.findUnique({
      where: { projectId_userId: { projectId, userId } },
      select: { role: true },
    });
    return membership?.role ?? null;
  }

  async isMaintainer(
    projectId: string,
    userId: string,
    db?: Db,
  ): Promise<boolean> {
    return (await this.getRole(projectId, userId, db)) !== null;
  }

  /** Loads the project and throws 403 unless the user may act on it. */
  async assertCanManage(
    projectId: string,
    user: AuthUser,
    options: AccessOptions = {},
    db?: Db,
  ): Promise<Project> {
    const {
      ownerOnly = false,
      allowAdmin = true,
      requireActive = true,
    } = options;
    const project = await this.getProject(projectId, db);
    if (requireActive && project.status !== 'ACTIVE') {
      throw new ForbiddenException(
        `Project ${project.githubFullName} is archived`,
      );
    }
    if (allowAdmin && user.role === 'ADMIN') return project;
    const role = await this.getRole(projectId, user.id, db);
    if (!role || (ownerOnly && role !== 'OWNER')) {
      throw new ForbiddenException(
        ownerOnly
          ? `Only the owner of ${project.githubFullName} can do this`
          : `You are not a maintainer of ${project.githubFullName}`,
      );
    }
    return project;
  }

  async maintainerUserIds(projectIds: string[], db?: Db): Promise<string[]> {
    if (projectIds.length === 0) return [];
    const rows = await this.db(db).maintainer.findMany({
      where: { projectId: { in: projectIds } },
      select: { userId: true },
    });
    return [...new Set(rows.map((r) => r.userId))];
  }
}
