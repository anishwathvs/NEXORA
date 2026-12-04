import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Event, Prisma } from '../../generated/prisma/client.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { AuditService, type Db } from '../../common/audit/audit.service.js';
import { isUniqueViolation } from '../../common/http/prisma-exception.filter.js';
import type { Page } from '../../common/validation/schemas.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  evaluateCommitment,
  type ConditionCheck,
} from '../commitments/commitment-rules.js';
import { CommitmentsService } from '../commitments/commitments.service.js';
import { GraphService } from '../dependencies/graph.service.js';
import {
  assessVersionImpact,
  type VersionImpact,
  type VersionVerdict,
} from '../dependencies/version-impact.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { ProjectAccessService } from '../projects/project-access.service.js';
import { eventFingerprint } from './event-fingerprint.js';
import type { ListEventsDto, RegisterEventDto } from './events.dto.js';

const MAX_PROPAGATION_DEPTH = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface ImpactedProject {
  projectId: string;
  name: string;
  githubFullName: string;
  depth: number;
  /** Direct dependents: the range they declared for the event's project. */
  versionRange?: string | null;
  verdict: VersionVerdict;
  reason: string;
  /** Transitive dependents: the dependency they reach the event through. */
  viaProjectId?: string;
}

export interface ImpactSummary {
  /** Dependents the event affects (version-aware for direct dependents). */
  affectedProjects: ImpactedProject[];
  /** Dependents the event does not affect, with the reason. */
  unaffectedProjects: ImpactedProject[];
  evaluatedCommitments: {
    commitmentId: string;
    eligible: boolean;
    checks: ConditionCheck[];
  }[];
  triggeredCommitmentIds: string[];
}

export type SystemEventInput = Omit<
  Prisma.EventUncheckedCreateInput,
  'fingerprint' | 'status'
>;

@Injectable()
export class EventsService {
  private readonly logger = new Logger(EventsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly graph: GraphService,
    private readonly commitments: CommitmentsService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
  ) {}

  async register(dto: RegisterEventDto, user: AuthUser) {
    await this.access.assertCanManage(dto.projectId, user);
    const { process, ...data } = dto;
    const fingerprint = eventFingerprint(data);
    let event: Event;
    try {
      event = await this.prisma.client.$transaction(async (tx) => {
        const created = await tx.event.create({
          data: { ...data, fingerprint, registeredById: user.id },
        });
        await this.audit.record(tx, {
          actorId: user.id,
          action: 'event.registered',
          entityType: 'Event',
          entityId: created.id,
          metadata: {
            type: created.type,
            severity: created.severity,
            fingerprint,
          },
        });
        return created;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        const existing = await this.prisma.client.event.findUnique({
          where: { fingerprint },
          select: { id: true, status: true },
        });
        throw new ConflictException({
          message: 'Duplicate event: this event has already been registered',
          existingEventId: existing?.id,
          existingStatus: existing?.status,
        });
      }
      throw error;
    }
    return process ? this.process(event.id, user) : event;
  }

  /**
   * Creates an event on behalf of the system (Chain Reaction Engine).
   * Idempotent: an existing event with the same identity is returned instead.
   */
  async registerSystemEvent(
    input: SystemEventInput,
  ): Promise<{ event: Event; created: boolean }> {
    const fingerprint = eventFingerprint({
      projectId: input.projectId,
      type: input.type,
      externalId: input.externalId,
      version: input.version,
      title: input.title,
    });
    try {
      const event = await this.prisma.client.$transaction(async (tx) => {
        const created = await tx.event.create({
          data: { ...input, fingerprint },
        });
        await this.audit.record(tx, {
          actorId: null,
          action: 'event.registered',
          entityType: 'Event',
          entityId: created.id,
          metadata: { type: created.type, source: created.source, fingerprint },
        });
        return created;
      });
      return { event, created: true };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      return {
        event: await this.prisma.client.event.findUniqueOrThrow({
          where: { fingerprint },
        }),
        created: false,
      };
    }
  }

  /**
   * Processes an event exactly once: finds affected downstream projects,
   * evaluates every ACTIVE commitment on the event's project and triggers the
   * eligible ones. `actor` is null for system-initiated processing.
   */
  async process(eventId: string, actor: AuthUser | null) {
    const event = await this.getRaw(eventId);
    if (actor)
      await this.access.assertCanManage(event.projectId, actor, {
        requireActive: false,
      });

    // Atomic claim: only one caller can move RECEIVED/FAILED → PROCESSING.
    const claimed = await this.prisma.client.event.updateMany({
      where: { id: eventId, status: { in: ['RECEIVED', 'FAILED'] } },
      data: { status: 'PROCESSING', processingError: null },
    });
    if (claimed.count !== 1) {
      const current = await this.getRaw(eventId);
      throw new ConflictException(
        current.status === 'PROCESSED'
          ? 'Event has already been processed'
          : `Event is ${current.status}`,
      );
    }

    try {
      return await this.prisma.client.$transaction(async (tx) => {
        const summary = await this.applyEvent(tx, event, actor?.id ?? null);
        const processed = await tx.event.update({
          where: { id: eventId },
          data: {
            status: 'PROCESSED',
            processedAt: new Date(),
            impactSummary: summary as unknown as Prisma.InputJsonValue,
          },
        });
        await this.audit.record(tx, {
          actorId: actor?.id ?? null,
          action: 'event.processed',
          entityType: 'Event',
          entityId: eventId,
          metadata: {
            affectedProjects: summary.affectedProjects.length,
            unaffectedProjects: summary.unaffectedProjects.length,
            triggeredCommitmentIds: summary.triggeredCommitmentIds,
          },
        });
        return processed;
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Processing event ${eventId} failed: ${message}`);
      await this.prisma.client.event.update({
        where: { id: eventId },
        data: { status: 'FAILED', processingError: message.slice(0, 1000) },
      });
      throw error;
    }
  }

  private async applyEvent(
    tx: Db,
    event: Event,
    actorId: string | null,
  ): Promise<ImpactSummary> {
    const reachable = await this.graph.downstreamClosure(
      event.projectId,
      MAX_PROPAGATION_DEPTH,
      tx,
    );
    const depthById = new Map(reachable.map((r) => [r.projectId, r.depth]));
    const projects = await tx.project.findMany({
      where: {
        id: { in: [event.projectId, ...reachable.map((r) => r.projectId)] },
      },
      select: { id: true, name: true, githubFullName: true },
    });
    const projectById = new Map(projects.map((p) => [p.id, p]));
    const source = projectById.get(event.projectId)!;
    // Every edge inside the reachable sub-graph, in one query.
    const edges = await tx.dependency.findMany({
      where: {
        upstreamProjectId: {
          in: [event.projectId, ...reachable.map((r) => r.projectId)],
        },
      },
      select: {
        upstreamProjectId: true,
        downstreamProjectId: true,
        versionRange: true,
      },
    });
    const describe = (
      projectId: string,
      impact: Pick<VersionImpact, 'verdict' | 'reason'>,
      extra: Partial<ImpactedProject> = {},
    ): ImpactedProject => ({
      projectId,
      name: projectById.get(projectId)?.name ?? '',
      githubFullName: projectById.get(projectId)?.githubFullName ?? '',
      depth: depthById.get(projectId) ?? 1,
      verdict: impact.verdict,
      reason: impact.reason,
      ...extra,
    });

    // Direct dependents: version-aware verdict from their declared range.
    const directImpact = new Map<string, VersionImpact>();
    const impacted = new Map<string, ImpactedProject>();
    for (const e of edges.filter(
      (x) => x.upstreamProjectId === event.projectId,
    )) {
      const impact = assessVersionImpact(e.versionRange, event);
      directImpact.set(e.downstreamProjectId, impact);
      impacted.set(
        e.downstreamProjectId,
        describe(e.downstreamProjectId, impact, {
          versionRange: e.versionRange,
        }),
      );
    }
    // Transitive dependents: affected only through an affected project. A
    // direct dependent its own range rules out is still affected when it also
    // depends on an affected project.
    const isAffected = (id: string) =>
      impacted.get(id)?.verdict !== undefined &&
      impacted.get(id)!.verdict !== 'UNAFFECTED';
    const queue = [...directImpact]
      .filter(([, i]) => i.affected)
      .map(([id]) => id);
    while (queue.length > 0) {
      const from = queue.shift()!;
      for (const e of edges) {
        const id = e.downstreamProjectId;
        if (
          e.upstreamProjectId !== from ||
          id === event.projectId ||
          isAffected(id)
        )
          continue;
        impacted.set(
          id,
          describe(
            id,
            {
              verdict: 'AFFECTED',
              reason: `Depends on ${projectById.get(from)?.name ?? 'an affected project'}, which is affected`,
            },
            {
              viaProjectId: from,
              versionRange: impacted.get(id)?.versionRange,
            },
          ),
        );
        queue.push(id);
      }
    }
    for (const r of reachable)
      if (!impacted.has(r.projectId))
        impacted.set(
          r.projectId,
          describe(r.projectId, {
            verdict: 'UNAFFECTED',
            reason:
              'Reaches the event only through projects it does not affect',
          }),
        );
    const all = [...impacted.values()].sort(
      (a, b) => a.depth - b.depth || a.name.localeCompare(b.name),
    );
    const affectedProjects = all.filter((p) => p.verdict !== 'UNAFFECTED');
    const unaffectedProjects = all.filter((p) => p.verdict === 'UNAFFECTED');

    const candidates = await tx.commitment.findMany({
      where: { upstreamProjectId: event.projectId, status: 'ACTIVE' },
      orderBy: { createdAt: 'asc' },
    });
    const evaluatedCommitments: ImpactSummary['evaluatedCommitments'] = [];
    const triggered: typeof candidates = [];
    const now = new Date();
    const parentCheck = await this.parentMilestoneCheck(tx, event);
    for (const commitment of candidates) {
      const evaluation = evaluateCommitment(commitment, event);
      const impact = directImpact.get(commitment.downstreamProjectId);
      if (impact) {
        evaluation.checks.push({
          condition: 'versionImpact',
          passed: impact.affected,
          detail: impact.reason,
        });
        evaluation.eligible = evaluation.eligible && impact.affected;
      }
      if (commitment.onchainParentId !== null && parentCheck) {
        // An on-chain child triggers only on its registered parent and parent
        // milestone, the rule CommitmentRegistry.triggerByParent enforces.
        const check = parentCheck(commitment);
        evaluation.checks.push(check);
        evaluation.eligible = evaluation.eligible && check.passed;
      }
      evaluatedCommitments.push({ commitmentId: commitment.id, ...evaluation });
      if (!evaluation.eligible) continue;
      await this.commitments.transition(
        tx,
        commitment.id,
        ['ACTIVE'],
        'TRIGGERED',
        {
          actorId,
          action: 'commitment.triggered',
          data: {
            triggeredByEventId: event.id,
            triggeredAt: now,
            deadlineAt: new Date(
              now.getTime() + commitment.deadlineDays * DAY_MS,
            ),
          },
          metadata: { eventId: event.id },
        },
      );
      await this.commitments.openMilestones(tx, commitment.id, now);
      triggered.push(commitment);
    }

    // Notify maintainers of directly affected projects.
    const direct = affectedProjects
      .filter((p) => directImpact.get(p.projectId)?.affected)
      .map((p) => p.projectId);
    if (direct.length > 0) {
      await this.notifications.notify(
        tx,
        await this.access.maintainerUserIds(direct, tx),
        {
          type: 'EVENT_AFFECTS_PROJECT',
          title: `${source.name}: ${event.type.replaceAll('_', ' ').toLowerCase()}`,
          body: `${event.title} (${event.severity}) affects a project you maintain.`,
          entityType: 'Event',
          entityId: event.id,
        },
      );
    }
    for (const commitment of triggered) {
      const recipients = await this.access.maintainerUserIds(
        [commitment.downstreamProjectId, commitment.sponsorProjectId],
        tx,
      );
      await this.notifications.notify(tx, recipients, {
        type: 'COMMITMENT_TRIGGERED',
        title: `Commitment triggered: ${commitment.title}`,
        body: `Submit a migration PR within ${commitment.deadlineDays} day(s) to qualify for ${commitment.amount.toString()} ${commitment.tokenSymbol}.`,
        entityType: 'Commitment',
        entityId: commitment.id,
      });
    }

    return {
      affectedProjects,
      unaffectedProjects,
      evaluatedCommitments,
      triggeredCommitmentIds: triggered.map((c) => c.id),
    };
  }

  /**
   * For a chain-reaction event: a check that a child commitment's registered
   * on-chain parent is the commitment whose execution produced the event, and
   * that the parent milestone it waits for (or every milestone) is released.
   */
  private async parentMilestoneCheck(tx: Db, event: Event) {
    if (event.source !== 'CHAIN_REACTION' || !event.sourceExecutionId)
      return null;
    const execution = await tx.execution.findUnique({
      where: { id: event.sourceExecutionId },
      select: {
        milestoneIndex: true,
        commitment: {
          select: {
            onchainChainId: true,
            onchainId: true,
            milestones: { select: { index: true, status: true } },
          },
        },
      },
    });
    if (!execution) return null;
    const parent = execution.commitment;
    return (child: {
      onchainChainId: number | null;
      onchainParentId: bigint | null;
      onchainParentMilestone: number | null;
    }): ConditionCheck => {
      if (
        parent.onchainId === null ||
        parent.onchainChainId !== child.onchainChainId ||
        parent.onchainId !== child.onchainParentId
      )
        return {
          condition: 'parentMilestone',
          passed: false,
          detail:
            'The event comes from a commitment other than the registered on-chain parent',
        };
      const wanted = child.onchainParentMilestone ?? 0;
      if (wanted === 0) {
        const all = parent.milestones.every((m) => m.status === 'RELEASED');
        return {
          condition: 'parentMilestone',
          passed: all,
          detail: all
            ? 'The parent released every milestone'
            : 'Waits for the parent to release every milestone',
        };
      }
      const released = parent.milestones.some(
        (m) => m.index === wanted - 1 && m.status === 'RELEASED',
      );
      return {
        condition: 'parentMilestone',
        passed: released,
        detail: released
          ? `The parent released milestone ${wanted}`
          : `Waits for the parent to release milestone ${wanted}`,
      };
    };
  }

  async list(query: ListEventsDto): Promise<Page<unknown>> {
    const where: Prisma.EventWhereInput = {
      ...(query.projectId ? { projectId: query.projectId } : {}),
      ...(query.type ? { type: query.type } : {}),
      ...(query.status ? { status: query.status } : {}),
    };
    const db = this.prisma.client;
    const [items, total] = await db.$transaction([
      db.event.findMany({
        where,
        orderBy: { occurredAt: 'desc' },
        skip: query.skip,
        take: query.take,
        include: {
          project: { select: { id: true, name: true, githubFullName: true } },
        },
      }),
      db.event.count({ where }),
    ]);
    return { items, total, skip: query.skip, take: query.take };
  }

  async get(id: string) {
    const event = await this.prisma.client.event.findUnique({
      where: { id },
      include: {
        project: { select: { id: true, name: true, githubFullName: true } },
        triggeredCommitments: {
          select: {
            id: true,
            title: true,
            status: true,
            downstreamProjectId: true,
          },
        },
      },
    });
    if (!event) throw new NotFoundException(`Event ${id} not found`);
    return event;
  }

  async getRaw(id: string): Promise<Event> {
    const event = await this.prisma.client.event.findUnique({ where: { id } });
    if (!event) throw new NotFoundException(`Event ${id} not found`);
    return event;
  }
}
