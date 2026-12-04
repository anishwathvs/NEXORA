import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { AuditService } from '../../common/audit/audit.service.js';
import { isUniqueViolation } from '../../common/http/prisma-exception.filter.js';
import type { Page } from '../../common/validation/schemas.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { parseRepositoryUrl } from '../github-integration/github-urls.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { publicUserSelect } from '../users/users.service.js';
import { ProjectAccessService } from './project-access.service.js';
import { RepositoryVerificationService } from './repository-verification.service.js';
import type {
  AddMaintainerDto,
  ListProjectsDto,
  RegisterProjectDto,
  UpdateProjectDto,
} from './projects.dto.js';

/** Commitment statuses that block archiving a project. */
const IN_FLIGHT = [
  'ACTIVE',
  'TRIGGERED',
  'MIGRATION_SUBMITTED',
  'APPROVED',
  'EXECUTING',
] as const;

@Injectable()
export class ProjectsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly repositories: RepositoryVerificationService,
  ) {}

  async register(dto: RegisterProjectDto, user: AuthUser) {
    const repo = parseRepositoryUrl(dto.repositoryUrl);
    if (!repo) {
      throw new BadRequestException(
        'repositoryUrl must be a GitHub repository URL such as https://github.com/owner/repo',
      );
    }
    if (dto.packageName && dto.ecosystem === 'OTHER') {
      throw new BadRequestException(
        'packageName requires a specific ecosystem',
      );
    }

    // Outside the transaction: a network call must not hold a database lock.
    const check = await this.repositories.checkForRegistration(
      repo.owner,
      repo.repo,
    );

    try {
      return await this.prisma.client.$transaction(async (tx) => {
        const project = await tx.project.create({
          data: {
            ...this.repositories.fields(check),
            name: dto.name ?? repo.repo,
            description: dto.description,
            githubFullName: repo.fullName,
            githubOwner: repo.owner,
            githubRepo: repo.repo,
            repositoryUrl: repo.url,
            ecosystem: dto.ecosystem,
            packageName: dto.packageName,
            homepageUrl: dto.homepageUrl,
            payoutAddress: dto.payoutAddress,
            ownerId: user.id,
            maintainers: {
              create: { userId: user.id, role: 'OWNER', addedById: user.id },
            },
          },
        });
        await this.audit.record(tx, {
          actorId: user.id,
          action: 'project.registered',
          entityType: 'Project',
          entityId: project.id,
          metadata: {
            githubFullName: repo.fullName,
            repositoryStatus: check.status,
            repositoryDetail: check.detail,
          },
        });
        return project;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException(
          `A project for ${repo.fullName}${dto.packageName ? ` or package ${dto.packageName}` : ''} is already registered${check.status === 'FOUND' ? ' (GitHub repositories are matched by id, so a renamed repository counts as the same one)' : ''}`,
        );
      }
      throw error;
    }
  }

  async list(query: ListProjectsDto, user: AuthUser): Promise<Page<unknown>> {
    const where: Prisma.ProjectWhereInput = {
      ...(query.ecosystem ? { ecosystem: query.ecosystem } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.mine ? { maintainers: { some: { userId: user.id } } } : {}),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: 'insensitive' } },
              { githubFullName: { contains: query.search.toLowerCase() } },
              { packageName: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const db = this.prisma.client;
    const [items, total] = await db.$transaction([
      db.project.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: query.skip,
        take: query.take,
        include: {
          _count: {
            select: {
              dependents: true,
              upstreamDependencies: true,
              maintainers: true,
            },
          },
        },
      }),
      db.project.count({ where }),
    ]);
    return { items, total, skip: query.skip, take: query.take };
  }

  async get(id: string) {
    const project = await this.prisma.client.project.findUnique({
      where: { id },
      include: {
        owner: { select: publicUserSelect },
        maintainers: {
          include: { user: { select: publicUserSelect } },
          orderBy: { createdAt: 'asc' },
        },
        _count: {
          select: {
            dependents: true,
            upstreamDependencies: true,
            sponsoredCommitments: true,
            incomingCommitments: true,
            events: true,
          },
        },
      },
    });
    if (!project) throw new NotFoundException(`Project ${id} not found`);
    return project;
  }

  async update(id: string, dto: UpdateProjectDto, user: AuthUser) {
    const project = await this.access.assertCanManage(id, user);
    const ecosystem = dto.ecosystem ?? project.ecosystem;
    const packageName =
      dto.packageName === undefined ? project.packageName : dto.packageName;
    if (packageName && ecosystem === 'OTHER')
      throw new BadRequestException(
        'packageName requires a specific ecosystem',
      );
    try {
      return await this.prisma.client.$transaction(async (tx) => {
        const updated = await tx.project.update({ where: { id }, data: dto });
        await this.audit.record(tx, {
          actorId: user.id,
          action: 'project.updated',
          entityType: 'Project',
          entityId: id,
          metadata: { fields: Object.keys(dto) },
        });
        return updated;
      });
    } catch (error) {
      if (isUniqueViolation(error))
        throw new ConflictException(
          'Another project already uses this package name',
        );
      throw error;
    }
  }

  async archive(id: string, user: AuthUser) {
    await this.access.assertCanManage(id, user, { ownerOnly: true });
    const inFlight = await this.prisma.client.commitment.count({
      where: {
        status: { in: [...IN_FLIGHT] },
        OR: [
          { sponsorProjectId: id },
          { upstreamProjectId: id },
          { downstreamProjectId: id },
        ],
      },
    });
    if (inFlight > 0) {
      throw new ConflictException(
        `Project has ${inFlight} commitment(s) in progress; resolve or cancel them first`,
      );
    }
    return this.prisma.client.$transaction(async (tx) => {
      const updated = await tx.project.update({
        where: { id },
        data: { status: 'ARCHIVED' },
      });
      await this.audit.record(tx, {
        actorId: user.id,
        action: 'project.archived',
        entityType: 'Project',
        entityId: id,
      });
      return updated;
    });
  }

  async listMaintainers(projectId: string) {
    await this.access.getProject(projectId);
    return this.prisma.client.maintainer.findMany({
      where: { projectId },
      include: { user: { select: publicUserSelect } },
      orderBy: { createdAt: 'asc' },
    });
  }

  async addMaintainer(
    projectId: string,
    dto: AddMaintainerDto,
    actor: AuthUser,
  ) {
    const project = await this.access.assertCanManage(projectId, actor, {
      ownerOnly: true,
    });
    const target = await this.prisma.client.user.findUnique({
      where: dto.userId
        ? { id: dto.userId }
        : { walletAddress: dto.walletAddress! },
    });
    if (!target)
      throw new NotFoundException(
        'User not found; they must sign in once before being added',
      );

    try {
      return await this.prisma.client.$transaction(async (tx) => {
        const maintainer = await tx.maintainer.create({
          data: {
            projectId,
            userId: target.id,
            role: 'MAINTAINER',
            addedById: actor.id,
          },
          include: { user: { select: publicUserSelect } },
        });
        await this.audit.record(tx, {
          actorId: actor.id,
          action: 'project.maintainer_added',
          entityType: 'Project',
          entityId: projectId,
          metadata: { userId: target.id },
        });
        await this.notifications.notify(tx, [target.id], {
          type: 'MAINTAINER_ADDED',
          title: `You are now a maintainer of ${project.name}`,
          body: `You were added as a maintainer of ${project.githubFullName}.`,
          entityType: 'Project',
          entityId: projectId,
        });
        return maintainer;
      });
    } catch (error) {
      if (isUniqueViolation(error))
        throw new ConflictException(
          'User is already a maintainer of this project',
        );
      throw error;
    }
  }

  async removeMaintainer(projectId: string, userId: string, actor: AuthUser) {
    await this.access.assertCanManage(projectId, actor, { ownerOnly: true });
    const membership = await this.prisma.client.maintainer.findUnique({
      where: { projectId_userId: { projectId, userId } },
    });
    if (!membership)
      throw new NotFoundException('User is not a maintainer of this project');
    if (membership.role === 'OWNER')
      throw new BadRequestException('The project owner cannot be removed');
    await this.prisma.client.$transaction(async (tx) => {
      await tx.maintainer.delete({ where: { id: membership.id } });
      await this.audit.record(tx, {
        actorId: actor.id,
        action: 'project.maintainer_removed',
        entityType: 'Project',
        entityId: projectId,
        metadata: { userId },
      });
    });
    return { removed: true };
  }
}
