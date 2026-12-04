import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { EventsService, type ImpactSummary } from '../events/events.service.js';

export interface ChainReactionResult {
  executionId: string;
  eventId: string;
  eventCreated: boolean;
  triggeredCommitmentIds: string[];
}

/**
 * Chain Reaction Engine.
 *
 * When a downstream migration's execution is confirmed on-chain, that
 * project has now adopted the upstream change, which is itself an event for
 * the project's own dependents. The engine emits a MIGRATION_COMPLETED event
 * for the downstream project and processes it, triggering commitments whose
 * WHEN clause is MIGRATION_COMPLETED on that project.
 *
 * It only reacts to executions already recorded as CONFIRMED with a
 * transaction hash; it never marks anything confirmed itself. Idempotent:
 * repeated calls for the same execution reuse the same event.
 */
@Injectable()
export class ChainReactionService {
  private readonly logger = new Logger(ChainReactionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
  ) {}

  async handleConfirmedExecution(
    executionId: string,
  ): Promise<ChainReactionResult> {
    const execution = await this.prisma.client.execution.findUnique({
      where: { id: executionId },
      include: {
        commitment: {
          include: {
            upstreamProject: { select: { name: true } },
            downstreamProject: { select: { id: true, name: true } },
            triggeredByEvent: {
              select: { id: true, severity: true, title: true },
            },
          },
        },
      },
    });
    if (!execution)
      throw new NotFoundException(`Execution ${executionId} not found`);
    if (
      execution.status !== 'CONFIRMED' ||
      !execution.txHash ||
      !execution.confirmedAt
    ) {
      throw new ConflictException(
        'Chain reactions only start from executions confirmed on-chain',
      );
    }

    const { commitment } = execution;
    const { event, created } = await this.events.registerSystemEvent({
      projectId: commitment.downstreamProjectId,
      type: 'MIGRATION_COMPLETED',
      severity: commitment.triggeredByEvent?.severity ?? 'MEDIUM',
      source: 'CHAIN_REACTION',
      title: `${commitment.downstreamProject.name} completed its migration for ${commitment.upstreamProject.name}`,
      description: commitment.triggeredByEvent
        ? `Migration for "${commitment.triggeredByEvent.title}" settled in transaction ${execution.txHash}.`
        : `Migration settled in transaction ${execution.txHash}.`,
      externalId: `execution:${execution.id}`,
      sourceExecutionId: execution.id,
      occurredAt: execution.confirmedAt,
    });

    let processed = event;
    if (event.status === 'RECEIVED' || event.status === 'FAILED') {
      processed = await this.events.process(event.id, null);
    }
    const summary = processed.impactSummary as unknown as ImpactSummary | null;
    const triggered = summary?.triggeredCommitmentIds ?? [];
    this.logger.log(
      `Execution ${executionId} → event ${event.id}: ${triggered.length} commitment(s) triggered`,
    );
    return {
      executionId,
      eventId: event.id,
      eventCreated: created,
      triggeredCommitmentIds: triggered,
    };
  }
}
