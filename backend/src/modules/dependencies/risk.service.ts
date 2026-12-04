import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ProjectAccessService } from '../projects/project-access.service.js';
import { GraphService } from './graph.service.js';
import { computeRiskScore, type RiskIncident } from './risk-score.js';

const INCIDENT_TYPES = [
  'BREAKING_CHANGE',
  'SECURITY_ADVISORY',
  'DEPRECATION',
  'MAINTAINER_ABANDONMENT',
] as const;
const OPEN_STATUSES = [
  'ACTIVE',
  'TRIGGERED',
  'MIGRATION_SUBMITTED',
  'APPROVED',
  'EXECUTING',
] as const;
const RESOLVED_STATUSES = ['APPROVED', 'EXECUTING', 'EXECUTED'] as const;

/** Loads Risk Radar inputs for a project from the database and scores them. */
@Injectable()
export class RiskService {
  private readonly windowDays: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly graph: GraphService,
    private readonly access: ProjectAccessService,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.windowDays = config.get('RISK_EVENT_WINDOW_DAYS', { infer: true });
  }

  async assessMany(projectIds: string[]) {
    const existing = await this.prisma.client.project.findMany({
      where: { id: { in: projectIds } },
      select: { id: true },
    });
    const items = [];
    for (const { id } of existing) {
      const a = await this.assess(id);
      items.push({ projectId: id, score: a.score, level: a.level, assessedAt: a.assessedAt });
    }
    return { items };
  }

  async assess(projectId: string) {
    const project = await this.access.getProject(projectId);
    const db = this.prisma.client;
    const now = new Date();
    const since = new Date(
      now.getTime() - this.windowDays * 24 * 60 * 60 * 1000,
    );

    const upstream = await this.graph.upstreamClosure(projectId, 10);
    const downstream = await this.graph.downstreamClosure(projectId, 10);
    const depthByProject = new Map(upstream.map((p) => [p.projectId, p.depth]));

    const events = await db.event.findMany({
      where: {
        projectId: { in: [...depthByProject.keys()] },
        type: { in: [...INCIDENT_TYPES] },
        status: { not: 'FAILED' },
        occurredAt: { gte: since },
      },
      select: {
        id: true,
        projectId: true,
        type: true,
        severity: true,
        title: true,
        occurredAt: true,
      },
    });
    const resolving = await db.commitment.findMany({
      where: {
        downstreamProjectId: projectId,
        triggeredByEventId: { in: events.map((e) => e.id) },
        status: { in: [...RESOLVED_STATUSES] },
      },
      select: { triggeredByEventId: true },
    });
    const resolvedEventIds = new Set(
      resolving.map((c) => c.triggeredByEventId),
    );
    const incidents: RiskIncident[] = events.map((e) => ({
      eventId: e.id,
      upstreamProjectId: e.projectId,
      type: e.type,
      severity: e.severity,
      depth: depthByProject.get(e.projectId) ?? 1,
      resolved: resolvedEventIds.has(e.id),
    }));

    const directDependencies = await db.dependency.findMany({
      where: { downstreamProjectId: projectId },
      select: {
        id: true,
        upstreamProjectId: true,
        commitments: {
          where: { status: { in: [...OPEN_STATUSES] } },
          select: { id: true },
          take: 1,
        },
      },
    });

    const openCommitments = await db.commitment.findMany({
      where: {
        downstreamProjectId: projectId,
        status: { in: [...OPEN_STATUSES] },
      },
      select: {
        id: true,
        amount: true,
        fundedAmount: true,
        tokenSymbol: true,
        status: true,
        deadlineAt: true,
      },
    });

    const assessment = computeRiskScore({
      incidents,
      directDependencies: directDependencies.map((d) => ({
        dependencyId: d.id,
        upstreamProjectId: d.upstreamProjectId,
        covered: d.commitments.length > 0,
      })),
      openCommitments: openCommitments.map((c) => ({
        commitmentId: c.id,
        amount: c.amount.toString(),
        fundedAmount: c.fundedAmount.toString(),
        tokenSymbol: c.tokenSymbol,
      })),
      pendingMigrations: openCommitments
        .filter(
          (c) => c.status === 'TRIGGERED' || c.status === 'MIGRATION_SUBMITTED',
        )
        .map((c) => ({
          commitmentId: c.id,
          deadlineAt: c.deadlineAt,
          submitted: c.status === 'MIGRATION_SUBMITTED',
        })),
      transitiveUpstreamCount: upstream.length,
      now,
    });

    return {
      project: {
        id: project.id,
        name: project.name,
        githubFullName: project.githubFullName,
      },
      assessedAt: now,
      windowDays: this.windowDays,
      ...assessment,
      context: {
        upstreamProjects: upstream.length,
        downstreamDependents: downstream.length,
        incidents: events,
      },
    };
  }
}
