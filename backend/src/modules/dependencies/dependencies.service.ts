import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { AuditService } from '../../common/audit/audit.service.js';
import { isUniqueViolation } from '../../common/http/prisma-exception.filter.js';
import type { Page } from '../../common/validation/schemas.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ProjectAccessService } from '../projects/project-access.service.js';
import type {
  CreateDependencyDto,
  GraphQueryDto,
  ListDependenciesDto,
} from './dependencies.dto.js';
import { GraphService } from './graph.service.js';

const projectSummary = {
  id: true,
  name: true,
  githubFullName: true,
  ecosystem: true,
  status: true,
} as const;
const GRAPH_NODE_LIMIT = 500;

@Injectable()
export class DependenciesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly graph: GraphService,
    private readonly audit: AuditService,
  ) {}

  /** Declared by a maintainer of the downstream project ("we depend on upstream"). */
  async create(dto: CreateDependencyDto, user: AuthUser) {
    if (dto.upstreamProjectId === dto.downstreamProjectId) {
      throw new BadRequestException('A project cannot depend on itself');
    }
    await this.access.assertCanManage(dto.downstreamProjectId, user);
    const upstream = await this.access.getProject(dto.upstreamProjectId);
    if (upstream.status !== 'ACTIVE')
      throw new BadRequestException('Upstream project is archived');

    try {
      return await this.prisma.client.$transaction(async (tx) => {
        // Serialise graph mutations so two concurrent inserts cannot form a cycle.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('nexora:dependency-graph'))`;
        const upstreamOfUpstream = await this.graph.upstreamClosure(
          dto.upstreamProjectId,
          50,
          tx,
        );
        if (
          upstreamOfUpstream.some(
            (p) => p.projectId === dto.downstreamProjectId,
          )
        ) {
          throw new ConflictException(
            'This dependency would create a cycle in the dependency graph',
          );
        }
        const dependency = await tx.dependency.create({
          data: { ...dto, createdById: user.id },
          include: {
            upstreamProject: { select: projectSummary },
            downstreamProject: { select: projectSummary },
          },
        });
        await this.audit.record(tx, {
          actorId: user.id,
          action: 'dependency.created',
          entityType: 'Dependency',
          entityId: dependency.id,
          metadata: {
            upstreamProjectId: dto.upstreamProjectId,
            downstreamProjectId: dto.downstreamProjectId,
          },
        });
        return dependency;
      });
    } catch (error) {
      if (isUniqueViolation(error))
        throw new ConflictException('This dependency already exists');
      throw error;
    }
  }

  async list(query: ListDependenciesDto): Promise<Page<unknown>> {
    const where: Prisma.DependencyWhereInput = query.projectId
      ? query.direction === 'upstream'
        ? { downstreamProjectId: query.projectId }
        : query.direction === 'downstream'
          ? { upstreamProjectId: query.projectId }
          : {
              OR: [
                { downstreamProjectId: query.projectId },
                { upstreamProjectId: query.projectId },
              ],
            }
      : {};
    const db = this.prisma.client;
    const [items, total] = await db.$transaction([
      db.dependency.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: query.skip,
        take: query.take,
        include: {
          upstreamProject: { select: projectSummary },
          downstreamProject: { select: projectSummary },
        },
      }),
      db.dependency.count({ where }),
    ]);
    return { items, total, skip: query.skip, take: query.take };
  }

  async get(id: string) {
    const dependency = await this.prisma.client.dependency.findUnique({
      where: { id },
      include: {
        upstreamProject: { select: projectSummary },
        downstreamProject: { select: projectSummary },
        _count: { select: { commitments: true } },
      },
    });
    if (!dependency) throw new NotFoundException(`Dependency ${id} not found`);
    return dependency;
  }

  async remove(id: string, user: AuthUser) {
    const dependency = await this.prisma.client.dependency.findUnique({
      where: { id },
      include: { _count: { select: { commitments: true } } },
    });
    if (!dependency) throw new NotFoundException(`Dependency ${id} not found`);
    await this.access.assertCanManage(dependency.downstreamProjectId, user, {
      requireActive: false,
    });
    if (dependency._count.commitments > 0) {
      throw new ConflictException(
        'Dependency is referenced by commitments and cannot be removed',
      );
    }
    await this.prisma.client.$transaction(async (tx) => {
      await tx.dependency.delete({ where: { id } });
      await this.audit.record(tx, {
        actorId: user.id,
        action: 'dependency.removed',
        entityType: 'Dependency',
        entityId: id,
        metadata: {
          upstreamProjectId: dependency.upstreamProjectId,
          downstreamProjectId: dependency.downstreamProjectId,
        },
      });
    });
    return { removed: true };
  }

  /**
   * Graph data shaped for React Flow: `nodes` (projects) and `edges`
   * (source = upstream, target = downstream), with each node's depth from the root.
   */
  async graphData(query: GraphQueryDto) {
    const db = this.prisma.client;
    const depthById = new Map<
      string,
      { depth: number; relation: 'root' | 'upstream' | 'downstream' }
    >();

    if (query.rootProjectId) {
      await this.access.getProject(query.rootProjectId);
      depthById.set(query.rootProjectId, { depth: 0, relation: 'root' });
      if (query.direction !== 'downstream') {
        for (const p of await this.graph.upstreamClosure(
          query.rootProjectId,
          query.depth,
        )) {
          depthById.set(p.projectId, { depth: -p.depth, relation: 'upstream' });
        }
      }
      if (query.direction !== 'upstream') {
        for (const p of await this.graph.downstreamClosure(
          query.rootProjectId,
          query.depth,
        )) {
          if (!depthById.has(p.projectId))
            depthById.set(p.projectId, {
              depth: p.depth,
              relation: 'downstream',
            });
        }
      }
    }

    const ids = query.rootProjectId ? [...depthById.keys()] : undefined;
    const projects = await db.project.findMany({
      where: ids ? { id: { in: ids } } : { status: 'ACTIVE' },
      select: { ...projectSummary, packageName: true, repositoryUrl: true },
      orderBy: { createdAt: 'asc' },
      take: GRAPH_NODE_LIMIT,
    });
    const nodeIds = projects.map((p) => p.id);
    const edges = await db.dependency.findMany({
      where: {
        upstreamProjectId: { in: nodeIds },
        downstreamProjectId: { in: nodeIds },
      },
      select: {
        id: true,
        upstreamProjectId: true,
        downstreamProjectId: true,
        dependencyType: true,
        versionRange: true,
      },
    });
    const commitmentCounts = await db.commitment.groupBy({
      by: ['dependencyId'],
      where: {
        dependencyId: { in: edges.map((e) => e.id) },
        status: { notIn: ['CANCELLED', 'EXPIRED'] },
      },
      _count: { _all: true },
    });
    const countByDependency = new Map(
      commitmentCounts.map((c) => [c.dependencyId, c._count._all]),
    );

    return {
      rootProjectId: query.rootProjectId ?? null,
      truncated: !ids && projects.length === GRAPH_NODE_LIMIT,
      nodes: projects.map((p) => ({
        id: p.id,
        data: {
          ...p,
          depth: depthById.get(p.id)?.depth ?? null,
          relation: depthById.get(p.id)?.relation ?? null,
        },
      })),
      edges: edges.map((e) => ({
        id: e.id,
        source: e.upstreamProjectId,
        target: e.downstreamProjectId,
        data: {
          dependencyType: e.dependencyType,
          versionRange: e.versionRange,
          activeCommitments: countByDependency.get(e.id) ?? 0,
        },
      })),
    };
  }
}
