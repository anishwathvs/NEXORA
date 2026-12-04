import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import type { Db } from '../../common/audit/audit.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';

export interface ReachableProject {
  projectId: string;
  /** Shortest number of dependency hops from the origin. */
  depth: number;
}

/**
 * Read-only traversal of the dependency graph using recursive CTEs.
 * An edge (upstream → downstream) means "downstream depends on upstream".
 */
@Injectable()
export class GraphService {
  constructor(private readonly prisma: PrismaService) {}

  /** Projects that depend on `projectId`, directly or transitively. */
  async downstreamClosure(
    projectId: string,
    maxDepth = 10,
    db?: Db,
  ): Promise<ReachableProject[]> {
    const rows = await (db ?? this.prisma.client).$queryRaw<
      { id: string; depth: number }[]
    >(Prisma.sql`
      WITH RECURSIVE reach AS (
        SELECT d."downstreamProjectId" AS id, 1 AS depth,
               ARRAY[d."upstreamProjectId", d."downstreamProjectId"] AS path
        FROM "Dependency" d WHERE d."upstreamProjectId" = ${projectId}::uuid
        UNION ALL
        SELECT d."downstreamProjectId", r.depth + 1, r.path || d."downstreamProjectId"
        FROM "Dependency" d JOIN reach r ON d."upstreamProjectId" = r.id
        WHERE r.depth < ${maxDepth} AND NOT (d."downstreamProjectId" = ANY(r.path))
      )
      SELECT id::text AS id, MIN(depth)::int AS depth FROM reach GROUP BY id ORDER BY depth, id`);
    return rows.map((r) => ({ projectId: r.id, depth: Number(r.depth) }));
  }

  /** Projects that `projectId` depends on, directly or transitively. */
  async upstreamClosure(
    projectId: string,
    maxDepth = 10,
    db?: Db,
  ): Promise<ReachableProject[]> {
    const rows = await (db ?? this.prisma.client).$queryRaw<
      { id: string; depth: number }[]
    >(Prisma.sql`
      WITH RECURSIVE reach AS (
        SELECT d."upstreamProjectId" AS id, 1 AS depth,
               ARRAY[d."downstreamProjectId", d."upstreamProjectId"] AS path
        FROM "Dependency" d WHERE d."downstreamProjectId" = ${projectId}::uuid
        UNION ALL
        SELECT d."upstreamProjectId", r.depth + 1, r.path || d."upstreamProjectId"
        FROM "Dependency" d JOIN reach r ON d."downstreamProjectId" = r.id
        WHERE r.depth < ${maxDepth} AND NOT (d."upstreamProjectId" = ANY(r.path))
      )
      SELECT id::text AS id, MIN(depth)::int AS depth FROM reach GROUP BY id ORDER BY depth, id`);
    return rows.map((r) => ({ projectId: r.id, depth: Number(r.depth) }));
  }
}
