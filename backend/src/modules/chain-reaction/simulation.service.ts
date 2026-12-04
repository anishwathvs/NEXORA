import { Injectable, NotFoundException } from '@nestjs/common';
import {
  Prisma,
  type Commitment,
  type EventType,
  type Severity,
} from '../../generated/prisma/client.js';
import type { Db } from '../../common/audit/audit.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  evaluateCommitment,
  type ConditionCheck,
} from '../commitments/commitment-rules.js';
import { GraphService } from '../dependencies/graph.service.js';

export interface IncidentScenario {
  projectId: string;
  eventType: EventType;
  severity: Severity;
  version?: string;
  previousVersion?: string;
  maxDepth: number;
  includeCascade: boolean;
}

export interface SimulatedCommitment {
  commitmentId: string;
  title: string;
  status: string;
  upstreamProjectId: string;
  downstreamProjectId: string;
  sponsorProjectId: string;
  /** 1 = triggered directly by the incident; n > 1 = after n-1 migrations complete. */
  stage: number;
  eligible: boolean;
  checks: ConditionCheck[];
  amount: string;
  fundedAmount: string;
  fundingGap: string;
  tokenSymbol: string;
}

/**
 * What-If Simulator. Runs entirely inside a READ ONLY database transaction,
 * so PostgreSQL itself rejects any write: simulations cannot modify records.
 */
@Injectable()
export class SimulationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly graph: GraphService,
  ) {}

  async simulateIncident(scenario: IncidentScenario) {
    return this.prisma.client.$transaction(async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      return this.run(tx, scenario);
    });
  }

  private async run(tx: Db, scenario: IncidentScenario) {
    const origin = await tx.project.findUnique({
      where: { id: scenario.projectId },
      select: { id: true, name: true, githubFullName: true },
    });
    if (!origin)
      throw new NotFoundException(`Project ${scenario.projectId} not found`);

    const reachable = await this.graph.downstreamClosure(
      scenario.projectId,
      scenario.maxDepth,
      tx,
    );
    const projects = await tx.project.findMany({
      where: { id: { in: reachable.map((r) => r.projectId) } },
      select: { id: true, name: true, githubFullName: true, status: true },
    });
    const projectById = new Map(projects.map((p) => [p.id, p]));

    const simulated: SimulatedCommitment[] = [];
    const toSimulated = (
      c: Commitment,
      stage: number,
      evaluation: { eligible: boolean; checks: ConditionCheck[] },
    ): SimulatedCommitment => ({
      commitmentId: c.id,
      title: c.title,
      status: c.status,
      upstreamProjectId: c.upstreamProjectId,
      downstreamProjectId: c.downstreamProjectId,
      sponsorProjectId: c.sponsorProjectId,
      stage,
      eligible: evaluation.eligible,
      checks: evaluation.checks,
      amount: c.amount.toString(),
      fundedAmount: c.fundedAmount.toString(),
      fundingGap: Prisma.Decimal.max(
        c.amount.minus(c.fundedAmount),
        0,
      ).toString(),
      tokenSymbol: c.tokenSymbol,
    });

    // Stage 1: commitments on the incident's project.
    const direct = await tx.commitment.findMany({
      where: {
        upstreamProjectId: scenario.projectId,
        status: { in: ['DRAFT', 'ACTIVE'] },
      },
    });
    const hypothetical = {
      projectId: scenario.projectId,
      type: scenario.eventType,
      severity: scenario.severity,
      version: scenario.version,
      previousVersion: scenario.previousVersion,
    };
    for (const c of direct)
      simulated.push(toSimulated(c, 1, evaluateCommitment(c, hypothetical)));

    // Cascade: once a downstream project's migration settles, the Chain
    // Reaction Engine emits MIGRATION_COMPLETED for it.
    if (scenario.includeCascade && reachable.length > 0) {
      const depthById = new Map(reachable.map((r) => [r.projectId, r.depth]));
      const cascade = await tx.commitment.findMany({
        where: {
          upstreamProjectId: { in: [...depthById.keys()] },
          triggerEventType: 'MIGRATION_COMPLETED',
          status: { in: ['DRAFT', 'ACTIVE'] },
        },
      });
      for (const c of cascade) {
        const evaluation = evaluateCommitment(c, {
          projectId: c.upstreamProjectId,
          type: 'MIGRATION_COMPLETED',
          severity: scenario.severity,
        });
        simulated.push(
          toSimulated(
            c,
            (depthById.get(c.upstreamProjectId) ?? 0) + 1,
            evaluation,
          ),
        );
      }
    }

    const eligible = simulated.filter((c) => c.eligible);
    const totals = new Map<
      string,
      { required: Prisma.Decimal; funded: Prisma.Decimal; gap: Prisma.Decimal }
    >();
    for (const c of eligible) {
      const t = totals.get(c.tokenSymbol) ?? {
        required: new Prisma.Decimal(0),
        funded: new Prisma.Decimal(0),
        gap: new Prisma.Decimal(0),
      };
      t.required = t.required.plus(c.amount);
      t.funded = t.funded.plus(Prisma.Decimal.min(c.fundedAmount, c.amount));
      t.gap = t.gap.plus(c.fundingGap);
      totals.set(c.tokenSymbol, t);
    }

    const affectedProjects = reachable.map((r) => {
      const covering = eligible.filter(
        (c) => c.downstreamProjectId === r.projectId,
      );
      const gapByToken: Record<string, string> = {};
      for (const c of covering) {
        gapByToken[c.tokenSymbol] = new Prisma.Decimal(
          gapByToken[c.tokenSymbol] ?? 0,
        )
          .plus(c.fundingGap)
          .toString();
      }
      return {
        projectId: r.projectId,
        name: projectById.get(r.projectId)?.name ?? null,
        githubFullName: projectById.get(r.projectId)?.githubFullName ?? null,
        depth: r.depth,
        eligibleCommitmentIds: covering.map((c) => c.commitmentId),
        covered: covering.length > 0,
        fundingGapByToken: gapByToken,
      };
    });

    return {
      simulated: true,
      persisted: false,
      scenario: { ...scenario, project: origin },
      summary: {
        affectedProjectCount: affectedProjects.length,
        coveredProjectCount: affectedProjects.filter((p) => p.covered).length,
        uncoveredProjectIds: affectedProjects
          .filter((p) => !p.covered)
          .map((p) => p.projectId),
        eligibleCommitmentCount: eligible.length,
        evaluatedCommitmentCount: simulated.length,
        fundingByToken: [...totals.entries()].map(([tokenSymbol, t]) => ({
          tokenSymbol,
          required: t.required.toString(),
          funded: t.funded.toString(),
          fundingGap: t.gap.toString(),
        })),
      },
      affectedProjects,
      commitments: simulated,
    };
  }
}
