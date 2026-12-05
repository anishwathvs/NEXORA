import { Injectable, Logger } from '@nestjs/common';
import type {
  Event,
  EventVerificationStatus,
} from '../../generated/prisma/client.js';
import { AuditService } from '../../common/audit/audit.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SEVERITY_RANK } from '../commitments/commitment-rules.js';
import { parseEvidenceUrl } from '../github-integration/github-urls.js';
import {
  GithubService,
  type FetchResult,
} from '../github-integration/github.service.js';
import { OFFICIAL_GITHUB_API_HOST } from '../journey/journey-evidence.js';
import { ChainClientService } from './chain-client.service.js';

interface Verdict {
  status: EventVerificationStatus;
  detail: string;
}

const normalizeVersion = (v: string) => v.trim().replace(/^v(?=\d)/i, '');

/**
 * Checks an event's facts against their source before the event oracle may
 * start an on-chain settlement window. The `source` label a client sends is
 * not trusted: a GITHUB event is VERIFIED only when the GitHub API confirms
 * the release, advisory or archived repository named by its sourceUrl, in
 * the event's own project repository.
 *
 * - MANUAL and SIMULATED events are never verified. A SIMULATED event can still
 *   start an on-chain window when ALLOW_SIMULATED_ONCHAIN_TRIGGER is on (test
 *   chains only; see ChainRelayerService); it stays UNVERIFIED.
 * - CHAIN_REACTION events are verified when their source execution's milestone
 *   payment was settled on-chain (FundsReleased recorded by the listener).
 * - Transient failures (network, rate limits) leave the event UNVERIFIED and
 *   are retried; definitive mismatches mark it FAILED.
 */
@Injectable()
export class EventVerificationService {
  private readonly logger = new Logger(EventVerificationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly github: GithubService,
    private readonly chain: ChainClientService,
    private readonly audit: AuditService,
  ) {}

  /** Names who answered, so a local stand-in is never reported as GitHub. */
  private confirmedBy(): string {
    const host = this.github.apiHost;
    return host === OFFICIAL_GITHUB_API_HOST
      ? '(confirmed by api.github.com)'
      : `(confirmed by a local GitHub stand-in at ${host}, not GitHub)`;
  }

  /** Verifies (once) and returns the stored status. */
  async ensureVerified(
    eventId: string,
  ): Promise<{ status: EventVerificationStatus; detail: string | null }> {
    const event = await this.prisma.client.event.findUniqueOrThrow({
      where: { id: eventId },
    });
    if (event.verificationStatus !== 'UNVERIFIED')
      return {
        status: event.verificationStatus,
        detail: event.verificationDetail,
      };
    const verdict = await this.check(event);
    if (verdict.status === 'UNVERIFIED') {
      if (verdict.detail !== event.verificationDetail)
        await this.prisma.client.event.update({
          where: { id: eventId },
          data: { verificationDetail: verdict.detail.slice(0, 500) },
        });
      return { status: 'UNVERIFIED', detail: verdict.detail };
    }
    await this.prisma.client.$transaction(async (tx) => {
      const updated = await tx.event.updateMany({
        where: { id: eventId, verificationStatus: 'UNVERIFIED' },
        data: {
          verificationStatus: verdict.status,
          verifiedAt: new Date(),
          verificationDetail: verdict.detail.slice(0, 500),
          verifiedVia:
            event.source === 'GITHUB'
              ? this.github.apiHost
              : event.source === 'CHAIN_REACTION'
                ? `chain:${this.chain.chainId}`
                : null,
        },
      });
      if (updated.count === 1)
        await this.audit.record(tx, {
          actorId: null,
          action:
            verdict.status === 'VERIFIED'
              ? 'event.verified'
              : 'event.verification_failed',
          entityType: 'Event',
          entityId: eventId,
          metadata: { source: event.source, detail: verdict.detail },
        });
    });
    this.logger.log(`Event ${eventId}: ${verdict.status} (${verdict.detail})`);
    return { status: verdict.status, detail: verdict.detail };
  }

  async check(event: Event): Promise<Verdict> {
    switch (event.source) {
      case 'MANUAL':
        return {
          status: 'UNVERIFIED',
          detail:
            'Manual events are not verified and never trigger payments automatically',
        };
      case 'SIMULATED':
        return {
          status: 'UNVERIFIED',
          detail:
            'Simulated events are demonstrations: never verified; they reach the chain only on a test chain with ALLOW_SIMULATED_ONCHAIN_TRIGGER, and payment still needs approver signatures',
        };
      case 'CHAIN_REACTION':
        return this.checkChainReaction(event);
      case 'GITHUB':
        return this.checkGithub(event);
    }
  }

  private async checkChainReaction(event: Event): Promise<Verdict> {
    if (!event.sourceExecutionId)
      return {
        status: 'FAILED',
        detail: 'Chain reaction event without a source execution',
      };
    const execution = await this.prisma.client.execution.findUnique({
      where: { id: event.sourceExecutionId },
      include: {
        commitment: { select: { onchainChainId: true } },
      },
    });
    if (!execution)
      return { status: 'FAILED', detail: 'Source execution not found' };
    if (execution.commitment.onchainChainId !== this.chain.chainId)
      return {
        status: 'FAILED',
        detail: 'Source execution was not settled on this chain',
      };
    // Evidence: the listener recorded this execution's milestone payment
    // from a final FundsReleased log of the same transaction.
    const release =
      execution.status === 'CONFIRMED' && execution.txHash
        ? await this.prisma.client.escrowRecord.findFirst({
            where: {
              commitmentId: execution.commitmentId,
              type: 'RELEASE',
              status: 'CONFIRMED',
              txHash: execution.txHash,
              milestoneIndex: execution.milestoneIndex,
              logIndex: { not: null },
            },
          })
        : null;
    if (release)
      return {
        status: 'VERIFIED',
        detail: `Source execution settled on-chain in ${execution.txHash}`,
      };
    return {
      status: 'UNVERIFIED',
      detail: 'Source execution is not confirmed on-chain yet',
    };
  }

  private async checkGithub(event: Event): Promise<Verdict> {
    const project = await this.prisma.client.project.findUniqueOrThrow({
      where: { id: event.projectId },
      select: { githubFullName: true },
    });
    const ref = event.sourceUrl ? parseEvidenceUrl(event.sourceUrl) : null;
    if (!ref)
      return {
        status: 'FAILED',
        detail:
          'sourceUrl is not a GitHub release, security advisory or repository URL',
      };
    if (ref.fullName !== project.githubFullName)
      return {
        status: 'FAILED',
        detail: `Evidence is from ${ref.fullName}, not the project repository ${project.githubFullName}`,
      };

    switch (event.type) {
      case 'RELEASE':
      case 'BREAKING_CHANGE': {
        if (ref.kind !== 'release')
          return {
            status: 'FAILED',
            detail: 'A release event needs a GitHub release URL',
          };
        const release = await this.github.fetchRelease(
          ref.owner,
          ref.repo,
          ref.tag,
        );
        const failed = this.fetchFailure(release, `release ${ref.tag}`);
        if (failed) return failed;
        if (!release.ok) throw new Error('unreachable');
        if (release.data.draft)
          return { status: 'FAILED', detail: `Release ${ref.tag} is a draft` };
        if (
          event.version &&
          normalizeVersion(event.version) !==
            normalizeVersion(release.data.tagName)
        )
          return {
            status: 'FAILED',
            detail: `Event version ${event.version} does not match release tag ${release.data.tagName}`,
          };
        if (event.previousVersion) {
          const previous = await this.findRelease(
            ref.owner,
            ref.repo,
            event.previousVersion,
          );
          if (previous) return previous;
        }
        return {
          status: 'VERIFIED',
          detail: `Release ${release.data.tagName} is published ${this.confirmedBy()}`,
        };
      }
      case 'SECURITY_ADVISORY': {
        if (ref.kind !== 'advisory')
          return {
            status: 'FAILED',
            detail: 'A security advisory event needs a GitHub advisory URL',
          };
        const advisory = await this.github.fetchAdvisory(
          ref.owner,
          ref.repo,
          ref.ghsaId,
        );
        const failed = this.fetchFailure(advisory, `advisory ${ref.ghsaId}`);
        if (failed) return failed;
        if (!advisory.ok) throw new Error('unreachable');
        if (advisory.data.state !== 'published')
          return {
            status: 'FAILED',
            detail: `Advisory ${ref.ghsaId} is ${advisory.data.state}`,
          };
        const reported = advisory.data.severity?.toUpperCase() as
          keyof typeof SEVERITY_RANK | undefined;
        if (!reported || !(reported in SEVERITY_RANK))
          return {
            status: 'FAILED',
            detail: `Advisory ${ref.ghsaId} has no severity`,
          };
        if (SEVERITY_RANK[event.severity] > SEVERITY_RANK[reported])
          return {
            status: 'FAILED',
            detail: `Event severity ${event.severity} overstates the advisory severity ${reported}`,
          };
        return {
          status: 'VERIFIED',
          detail: `Advisory ${ref.ghsaId} is published (${reported}) ${this.confirmedBy()}`,
        };
      }
      case 'DEPRECATION':
      case 'MAINTAINER_ABANDONMENT': {
        const repo = await this.github.fetchRepository(ref.owner, ref.repo);
        const failed = this.fetchFailure(repo, `repository ${ref.fullName}`);
        if (failed) return failed;
        if (!repo.ok) throw new Error('unreachable');
        return repo.data.archived
          ? {
              status: 'VERIFIED',
              detail: `Repository ${ref.fullName} is archived ${this.confirmedBy()}`,
            }
          : {
              status: 'FAILED',
              detail: `Repository ${ref.fullName} is not archived`,
            };
      }
      case 'MIGRATION_COMPLETED':
        return {
          status: 'FAILED',
          detail:
            'MIGRATION_COMPLETED events come only from the Chain Reaction Engine',
        };
    }
  }

  private async findRelease(
    owner: string,
    repo: string,
    version: string,
  ): Promise<Verdict | null> {
    const bare = normalizeVersion(version);
    let lastError: Verdict | null = null;
    for (const tag of new Set([version, `v${bare}`, bare])) {
      const result = await this.github.fetchRelease(owner, repo, tag);
      if (result.ok) return null;
      lastError = this.fetchFailure(result, `previous release ${version}`);
      if (lastError?.status === 'UNVERIFIED') return lastError;
    }
    return lastError;
  }

  private fetchFailure(
    result: FetchResult<unknown>,
    what: string,
  ): Verdict | null {
    if (result.ok) return null;
    if (result.status === 404)
      return { status: 'FAILED', detail: `GitHub has no ${what}` };
    // Rate limits, timeouts and server errors: try again later.
    return {
      status: 'UNVERIFIED',
      detail: `Could not check ${what}: ${result.error}`,
    };
  }
}
