import { Injectable, NotFoundException } from '@nestjs/common';
import type { Event, Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { EscrowService } from '../escrow/escrow.service.js';
import {
  conditionResults,
  provenanceLabel,
  verificationAuthority,
} from './journey-evidence.js';

/** Where a fact came from, as shown to people. Never upgraded by the UI. */
export type Provenance =
  | 'GITHUB_VERIFIED'
  | 'GITHUB_UNVERIFIED'
  | 'GITHUB_VERIFICATION_FAILED'
  | 'MANUAL'
  | 'SIMULATED'
  | 'CHAIN_REACTION'
  | 'ONCHAIN';

export function eventProvenance(
  e: Pick<Event, 'source' | 'verificationStatus'>,
): Provenance {
  if (e.source === 'SIMULATED') return 'SIMULATED';
  if (e.source === 'CHAIN_REACTION') return 'CHAIN_REACTION';
  if (e.source === 'GITHUB')
    return e.verificationStatus === 'VERIFIED'
      ? 'GITHUB_VERIFIED'
      : e.verificationStatus === 'FAILED'
        ? 'GITHUB_VERIFICATION_FAILED'
        : 'GITHUB_UNVERIFIED';
  return 'MANUAL';
}

const CHAINS: Record<number, string> = {
  31337: 'Local Hardhat',
  80002: 'Polygon Amoy',
};

const MAX_DEPTH = 6;
const MAX_COMMITMENTS = 40;

const projectRef = {
  select: { id: true, name: true, githubFullName: true },
} as const;

/**
 * The "chain of consequences" around a commitment, assembled from persisted
 * records only: the upstream event at its root, the projects it affected, each
 * commitment it triggered with funding, migrations, approvals, executions and
 * chain transactions, and the reaction events those executions caused, down
 * the dependency chain. Read-only; it states nothing the records do not.
 */
@Injectable()
export class JourneyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly escrow: EscrowService,
  ) {}

  async forCommitment(commitmentId: string) {
    const start = await this.prisma.client.commitment.findUnique({
      where: { id: commitmentId },
      select: { id: true, triggeredByEventId: true },
    });
    if (!start)
      throw new NotFoundException(`Commitment ${commitmentId} not found`);

    // Walk up: a reaction event points at the execution that caused it.
    let rootEventId = start.triggeredByEventId;
    for (let i = 0; rootEventId && i < MAX_DEPTH; i++) {
      const event = await this.prisma.client.event.findUniqueOrThrow({
        where: { id: rootEventId },
        select: {
          sourceExecution: {
            select: { commitment: { select: { triggeredByEventId: true } } },
          },
        },
      });
      const parent = event.sourceExecution?.commitment.triggeredByEventId;
      if (!parent) break;
      rootEventId = parent;
    }

    const budget = { commitments: 0 };
    if (!rootEventId)
      return {
        focusCommitmentId: commitmentId,
        root: null,
        commitments: [await this.commitmentNode(commitmentId, 0, budget)],
      };
    return {
      focusCommitmentId: commitmentId,
      root: await this.eventNode(rootEventId, 0, budget),
      commitments: [],
    };
  }

  private async eventNode(
    eventId: string,
    depth: number,
    budget: { commitments: number },
  ): Promise<Record<string, unknown>> {
    const e = await this.prisma.client.event.findUniqueOrThrow({
      where: { id: eventId },
      include: {
        project: projectRef,
        registeredBy: { select: { walletAddress: true, displayName: true } },
        triggeredCommitments: {
          select: { id: true },
          orderBy: { createdAt: 'asc' },
        },
        sourceExecution: {
          select: { id: true, txHash: true, commitmentId: true },
        },
      },
    });
    const commitments = [];
    if (depth < MAX_DEPTH)
      for (const c of e.triggeredCommitments) {
        if (budget.commitments >= MAX_COMMITMENTS) break;
        const node = await this.commitmentNode(c.id, depth + 1, budget);
        // The stored WHEN/IF evaluation of this commitment against this event.
        node.conditionResults = conditionResults(e.impactSummary, c.id);
        commitments.push(node);
      }
    // Who was told: notifications about this event and the commitments it
    // triggered, as counts per type (no recipient identities).
    const notified = await this.prisma.client.notification.groupBy({
      by: ['type', 'entityType', 'entityId'],
      where: {
        OR: [
          { entityType: 'Event', entityId: e.id },
          {
            entityType: 'Commitment',
            entityId: { in: e.triggeredCommitments.map((c) => c.id) },
          },
        ],
      },
      _count: { _all: true },
      _min: { createdAt: true },
    });
    return {
      kind: 'event',
      id: e.id,
      project: e.project,
      type: e.type,
      severity: e.severity,
      title: e.title,
      version: e.version,
      previousVersion: e.previousVersion,
      affectedRange: e.affectedRange,
      source: e.source,
      sourceUrl: e.sourceUrl,
      provenance: eventProvenance(e),
      /** Who confirmed the facts; a local GitHub stand-in is never GITHUB_API. */
      verificationAuthority: verificationAuthority(e),
      verifiedVia: e.verifiedVia,
      provenanceLabel: provenanceLabel(e),
      notifications: notified.map((n) => ({
        type: n.type,
        entityType: n.entityType,
        entityId: n.entityId,
        recipients: n._count._all,
        firstSentAt: n._min.createdAt,
      })),
      /** No registering user: created by the webhook adapter or the reaction engine. */
      automated: e.registeredById === null,
      registeredBy: e.registeredBy,
      verificationStatus: e.verificationStatus,
      verificationDetail: e.verificationDetail,
      status: e.status,
      occurredAt: e.occurredAt,
      createdAt: e.createdAt,
      sourceExecution: e.sourceExecution,
      impact: e.impactSummary as Prisma.JsonValue,
      commitments,
    };
  }

  private async commitmentNode(
    id: string,
    depth: number,
    budget: { commitments: number },
  ): Promise<Record<string, unknown>> {
    budget.commitments += 1;
    const c = await this.prisma.client.commitment.findUniqueOrThrow({
      where: { id },
      include: {
        sponsorProject: projectRef,
        upstreamProject: projectRef,
        downstreamProject: projectRef,
        milestones: { orderBy: { index: 'asc' } },
        migrations: {
          orderBy: { createdAt: 'asc' },
          include: {
            submittedBy: { select: { walletAddress: true, displayName: true } },
            approvals: {
              orderBy: { createdAt: 'asc' },
              include: {
                approver: {
                  select: { walletAddress: true, displayName: true },
                },
                approverProject: projectRef,
              },
            },
            releaseSignatures: {
              select: { signer: true, milestoneIndex: true, createdAt: true },
            },
          },
        },
        executions: {
          orderBy: { createdAt: 'asc' },
          include: { reactionEvents: { select: { id: true } } },
        },
      },
    });
    const [transactions, funding, parent] = await Promise.all([
      this.prisma.client.chainTransaction.findMany({
        where: { commitmentId: id },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          kind: true,
          status: true,
          txHash: true,
          blockNumber: true,
          milestoneIndex: true,
          error: true,
          createdAt: true,
          confirmedAt: true,
        },
      }),
      this.escrow.fundingSummary(id),
      c.onchainParentId !== null && c.onchainChainId !== null
        ? this.prisma.client.commitment.findUnique({
            where: {
              onchainChainId_onchainId: {
                onchainChainId: c.onchainChainId,
                onchainId: c.onchainParentId,
              },
            },
            select: { id: true, title: true },
          })
        : null,
    ]);
    const escrowTxs = await this.prisma.client.escrowRecord.findMany({
      where: { commitmentId: id },
      orderBy: { createdAt: 'asc' },
      select: {
        type: true,
        status: true,
        amount: true,
        txHash: true,
        milestoneIndex: true,
        fromAddress: true,
        toAddress: true,
        createdAt: true,
      },
    });

    const executions = [];
    for (const x of c.executions) {
      const reactions = [];
      if (depth < MAX_DEPTH)
        for (const r of x.reactionEvents)
          reactions.push(await this.eventNode(r.id, depth + 1, budget));
      executions.push({
        id: x.id,
        milestoneIndex: x.milestoneIndex,
        status: x.status,
        amount: x.amount,
        tokenSymbol: x.tokenSymbol,
        recipientAddress: x.recipientAddress,
        txHash: x.txHash,
        blockNumber: x.blockNumber,
        failureReason: x.failureReason,
        submittedAt: x.submittedAt,
        confirmedAt: x.confirmedAt,
        reactions,
      });
    }

    return {
      kind: 'commitment',
      id: c.id,
      title: c.title,
      status: c.status,
      triggerEventType: c.triggerEventType,
      sponsor: c.sponsorProject,
      upstream: c.upstreamProject,
      downstream: c.downstreamProject,
      amount: c.amount,
      tokenSymbol: c.tokenSymbol,
      requiredApprovals: c.requiredApprovals,
      network:
        c.onchainChainId === null
          ? null
          : {
              chainId: c.onchainChainId,
              name: CHAINS[c.onchainChainId] ?? `Chain ${c.onchainChainId}`,
            },
      onchain: {
        id: c.onchainId,
        status: c.onchainStatus,
        approvers: c.onchainApprovers,
        registeredTxHash: c.onchainRegisteredTxHash,
        parentId: c.onchainParentId,
        parentMilestone: c.onchainParentMilestone,
        parentCommitment: parent,
      },
      funding: { status: funding.fundingStatus, balances: funding.balances },
      milestones: c.milestones.map((m) => ({
        index: m.index,
        title: m.title,
        amount: m.amount,
        status: m.status,
        requiredApprovals: m.requiredApprovals,
        deadlineAt: m.deadlineAt,
      })),
      migrations: c.migrations.map((m) => ({
        id: m.id,
        prUrl: m.prUrl,
        milestoneIndex: m.milestoneIndex,
        reviewStatus: m.reviewStatus,
        metadataStatus: m.metadataStatus,
        prState: m.prState,
        merged: m.merged,
        githubAuthor: m.githubAuthor,
        headSha: m.headSha,
        submittedBy: m.submittedBy,
        approvals: m.approvals.map((a) => ({
          decision: a.decision,
          approver: a.approver,
          approverProject: a.approverProject,
          createdAt: a.createdAt,
          signed: m.releaseSignatures.some(
            (s) =>
              s.signer.toLowerCase() === a.approver.walletAddress.toLowerCase(),
          ),
        })),
      })),
      executions,
      transactions,
      escrowRecords: escrowTxs,
    };
  }
}
