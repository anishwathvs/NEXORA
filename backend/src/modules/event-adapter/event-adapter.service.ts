import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import type { Project } from '../../generated/prisma/client.js';
import { AuditService } from '../../common/audit/audit.service.js';
import { isUniqueViolation } from '../../common/http/prisma-exception.filter.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { EventVerificationService } from '../blockchain/event-verification.service.js';
import {
  EventsService,
  type ImpactSummary,
  type SystemEventInput,
} from '../events/events.service.js';
import { GithubService } from '../github-integration/github.service.js';
import {
  ADVISORY_SEVERITY,
  advisoryAffectedRange,
  classifyRelease,
  envelopeSchema,
  parseDelivery,
  previousStableVersion,
  type AdvisoryPayload,
  type ReleasePayload,
} from './github-webhook.mapper.js';
import {
  projectWebhookSecret,
  verifyWebhookSignature,
} from './webhook-signature.js';

export interface WebhookRequest {
  eventName?: string;
  deliveryId?: string;
  signature?: string;
  contentType?: string;
  rawBody?: Buffer;
}

export interface WebhookResult {
  status: 'processed' | 'ignored' | 'duplicate' | 'pong';
  deliveryId?: string;
  eventId?: string | null;
  detail: string;
}

export const WEBHOOK_EVENTS = ['release', 'repository_advisory'] as const;

export const INVALID_SIGNATURE =
  'Invalid or missing X-Hub-Signature-256 for a registered repository';

/**
 * Event adapter for GitHub webhooks: turns signed release and repository
 * advisory deliveries into NEXORA events and runs them through the existing
 * commitment engine.
 *
 * Trust: a delivery is accepted only with a valid X-Hub-Signature-256 made
 * with the repository's own project secret. Unsigned, mis-signed and
 * unregistered-repository requests are rejected and never stored. A signed
 * delivery proves it came from that repository's webhook; the event is
 * marked VERIFIED only once the GitHub API also confirms the release or
 * advisory (otherwise it stays UNVERIFIED and is retried by the oracle).
 *
 * Idempotency: deliveries are keyed by X-GitHub-Delivery. A redelivery of a
 * processed delivery returns "duplicate"; one that FAILED is retried. The
 * same release arriving under a new delivery id maps to the existing event
 * (event fingerprints), which is processed at most once.
 */
@Injectable()
export class EventAdapterService {
  private readonly logger = new Logger(EventAdapterService.name);
  private readonly master?: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
    private readonly verification: EventVerificationService,
    private readonly github: GithubService,
    private readonly audit: AuditService,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.master = config.get('GITHUB_WEBHOOK_SECRET', { infer: true });
  }

  get enabled(): boolean {
    return Boolean(this.master);
  }

  secretFor(project: Pick<Project, 'id' | 'webhookSecretVersion'>): string | null {
    return this.master
      ? projectWebhookSecret(this.master, project.id, project.webhookSecretVersion)
      : null;
  }

  /**
   * Replaces a project's webhook secret: the previous one stops working at
   * once (deliveries signed with it are rejected) and other projects are not
   * affected. The audit log records the rotation, never the secret.
   */
  async rotateSecret(projectId: string, actorId: string): Promise<number> {
    return this.prisma.client.$transaction(async (tx) => {
      const project = await tx.project.update({
        where: { id: projectId },
        data: { webhookSecretVersion: { increment: 1 } },
        select: { webhookSecretVersion: true },
      });
      await this.audit.record(tx, {
        actorId,
        action: 'project.webhook_secret_rotated',
        entityType: 'Project',
        entityId: projectId,
        metadata: { version: project.webhookSecretVersion },
      });
      return project.webhookSecretVersion;
    });
  }

  async handle(req: WebhookRequest): Promise<WebhookResult> {
    if (!this.master)
      throw new ServiceUnavailableException(
        'GitHub webhooks are not configured on this server (GITHUB_WEBHOOK_SECRET)',
      );
    if (!req.contentType?.toLowerCase().startsWith('application/json'))
      throw new UnsupportedMediaTypeException(
        'Configure the webhook with content type application/json',
      );
    const eventName = req.eventName?.trim();
    const deliveryId = req.deliveryId?.trim();
    if (!eventName || !/^[a-z_]{1,50}$/.test(eventName))
      throw new BadRequestException('Missing or invalid X-GitHub-Event header');
    if (!deliveryId || !/^[\w-]{1,100}$/.test(deliveryId))
      throw new BadRequestException(
        'Missing or invalid X-GitHub-Delivery header',
      );
    if (!req.rawBody?.length) throw new BadRequestException('Empty body');

    let payload: unknown;
    try {
      payload = JSON.parse(req.rawBody.toString('utf8'));
    } catch {
      throw new BadRequestException('Body is not valid JSON');
    }
    const envelope = envelopeSchema.safeParse(payload);
    if (!envelope.success)
      throw new BadRequestException('Payload has no repository');
    const fullName = envelope.data.repository.full_name.toLowerCase();
    const project = await this.prisma.client.project.findUnique({
      where: { githubFullName: fullName },
    });
    // An unregistered repository has no secret to check the signature with.
    // It gets the same answer as a bad signature, so unsigned requests cannot
    // find out which repositories are registered.
    if (
      !project ||
      !verifyWebhookSignature(
        projectWebhookSecret(
          this.master,
          project.id,
          project.webhookSecretVersion,
        ),
        req.rawBody,
        req.signature,
      )
    )
      throw new UnauthorizedException(INVALID_SIGNATURE);

    // Repository identity: GitHub's numeric id survives renames but not a
    // delete-and-recreate. A secret installed on another repository is refused.
    const repositoryId = BigInt(envelope.data.repository.id);
    if (project.githubRepoId !== null && project.githubRepoId !== repositoryId)
      throw new ConflictException(
        `Delivery comes from GitHub repository id ${repositoryId}, but ${fullName} is registered as id ${project.githubRepoId}`,
      );
    await this.recordControl(project, repositoryId, eventName);

    const parsed = parseDelivery(eventName, payload);
    if (parsed.kind === 'ping')
      return { status: 'pong', detail: `Webhook for ${fullName} is connected` };
    if (parsed.kind === 'invalid') throw new BadRequestException(parsed.reason);

    const payloadSha256 = createHash('sha256')
      .update(req.rawBody)
      .digest('hex');
    const claim = await this.claim(deliveryId, payloadSha256, {
      eventName,
      action: envelope.data.action ?? null,
      projectId: project.id,
      repositoryFullName: fullName,
      repositoryId,
    });
    if (claim.duplicate)
      return {
        status: 'duplicate',
        deliveryId,
        eventId: claim.eventId,
        detail: `Delivery already ${claim.status.toLowerCase()}`,
      };

    if (parsed.kind === 'ignore') {
      await this.finish(deliveryId, 'IGNORED', parsed.reason, null);
      return { status: 'ignored', deliveryId, detail: parsed.reason };
    }

    try {
      // The same release may already be known (registered manually, or
      // classified differently by an earlier delivery): reuse that event.
      const known =
        parsed.kind === 'release'
          ? await this.findSameRelease(project.id, parsed.release.tag_name)
          : null;
      const { event, created } = known
        ? { event: known, created: false }
        : await this.events.registerSystemEvent(
            parsed.kind === 'release'
              ? await this.releaseEvent(project, parsed.release)
              : this.advisoryEvent(project, parsed.advisory),
          );
      let summary = (event.impactSummary ?? null) as ImpactSummary | null;
      if (event.status === 'RECEIVED' || event.status === 'FAILED') {
        try {
          summary = (await this.events.process(event.id, null))
            .impactSummary as unknown as ImpactSummary;
        } catch (error) {
          // Another delivery of the same release is processing it right now.
          if (!(error instanceof ConflictException)) throw error;
        }
      }
      const verified =
        event.source === 'GITHUB'
          ? await this.verification.ensureVerified(event.id)
          : {
              status: 'UNVERIFIED',
              detail: `Existing ${event.source} event; not re-verified`,
            };
      const detail = [
        created
          ? `Created event ${event.id}`
          : `Matched existing event ${event.id} (${event.source})`,
        summary
          ? `${summary.affectedProjects.length} affected, ${summary.unaffectedProjects?.length ?? 0} unaffected, ${summary.triggeredCommitmentIds.length} commitment(s) triggered`
          : null,
        `GitHub API verification: ${verified.status}${verified.detail ? ` (${verified.detail})` : ''}`,
      ]
        .filter(Boolean)
        .join('; ');
      await this.finish(deliveryId, 'PROCESSED', detail, event.id);
      return { status: 'processed', deliveryId, eventId: event.id, detail };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Webhook delivery ${deliveryId} failed: ${message}`);
      await this.finish(deliveryId, 'FAILED', message, null);
      throw error;
    }
  }

  /**
   * A delivery signed with the project's secret proves someone with admin
   * access to the repository installed the webhook: record that as
   * ownership evidence (once), and the repository id if not yet known.
   */
  private async recordControl(
    project: Project,
    repositoryId: bigint,
    eventName: string,
  ) {
    if (project.ownershipStatus === 'VERIFIED' && project.githubRepoId !== null)
      return;
    try {
      await this.prisma.client.$transaction(async (tx) => {
        const updated = await tx.project.updateMany({
          where: {
            id: project.id,
            OR: [{ githubRepoId: null }, { githubRepoId: repositoryId }],
          },
          data: {
            githubRepoId: repositoryId,
            ...(project.ownershipStatus === 'VERIFIED'
              ? {}
              : {
                  ownershipStatus: 'VERIFIED' as const,
                  ownershipMethod: 'SIGNED_WEBHOOK' as const,
                  ownershipVerifiedAt: new Date(),
                  ownershipDetail: `A "${eventName}" delivery was signed with this project's webhook secret: someone with admin access to the repository installed the webhook`,
                }),
          },
        });
        if (updated.count === 1 && project.ownershipStatus !== 'VERIFIED')
          await this.audit.record(tx, {
            actorId: null,
            action: 'project.ownership_verified',
            entityType: 'Project',
            entityId: project.id,
            metadata: {
              method: 'SIGNED_WEBHOOK',
              githubRepoId: repositoryId.toString(),
            },
          });
      });
    } catch (error) {
      // Another project already holds this repository id (a renamed duplicate):
      // leave ownership unverified rather than fail the delivery.
      if (!isUniqueViolation(error)) throw error;
      this.logger.warn(
        `Repository id ${repositoryId} is already registered to another project; ${project.githubFullName} not marked verified`,
      );
    }
  }

  /** Records the delivery; returns duplicate unless it is new or a retry of a failure. */
  private async claim(
    deliveryId: string,
    payloadSha256: string,
    data: {
      eventName: string;
      action: string | null;
      projectId: string;
      repositoryFullName: string;
      repositoryId: bigint;
    },
  ): Promise<
    | { duplicate: false }
    | { duplicate: true; status: string; eventId: string | null }
  > {
    const db = this.prisma.client;
    const existing = await db.webhookDelivery.findUnique({
      where: { deliveryId },
    });
    if (existing) {
      if (
        existing.payloadSha256 !== payloadSha256 ||
        existing.projectId !== data.projectId
      )
        throw new ConflictException(
          'This delivery id was already received with a different payload',
        );
      if (existing.status !== 'FAILED')
        return {
          duplicate: true,
          status: existing.status,
          eventId: existing.eventId,
        };
      // Retry a failed delivery; the attempts guard makes concurrent retries claim it once.
      const retried = await db.webhookDelivery.updateMany({
        where: { deliveryId, status: 'FAILED', attempts: existing.attempts },
        data: { attempts: { increment: 1 }, detail: 'Retrying' },
      });
      return retried.count === 1
        ? { duplicate: false }
        : { duplicate: true, status: 'FAILED', eventId: null };
    }
    try {
      await db.webhookDelivery.create({
        data: {
          deliveryId,
          payloadSha256,
          status: 'FAILED',
          detail: 'Processing',
          ...data,
        },
      });
      return { duplicate: false };
    } catch (error) {
      if (isUniqueViolation(error))
        return { duplicate: true, status: 'PROCESSING', eventId: null };
      throw error;
    }
  }

  private async finish(
    deliveryId: string,
    status: 'PROCESSED' | 'IGNORED' | 'FAILED',
    detail: string,
    eventId: string | null,
  ) {
    await this.prisma.client.$transaction(async (tx) => {
      const d = await tx.webhookDelivery.update({
        where: { deliveryId },
        data: { status, detail: detail.slice(0, 500), eventId },
      });
      await this.audit.record(tx, {
        actorId: null,
        action: `webhook.${status.toLowerCase()}`,
        entityType: 'WebhookDelivery',
        entityId: d.id,
        metadata: {
          deliveryId,
          eventName: d.eventName,
          repository: d.repositoryFullName,
          eventId,
          detail: detail.slice(0, 300),
        },
      });
    });
  }

  private async releaseEvent(
    project: Project,
    release: ReleasePayload,
  ): Promise<SystemEventInput> {
    const previousVersion = previousStableVersion(
      release.tag_name,
      await this.knownVersions(project, release.tag_name),
    );
    const c = classifyRelease({
      tag: release.tag_name,
      previousVersion,
      prerelease: release.prerelease,
      name: release.name,
      body: release.body,
    });
    const description = [
      `NEXORA classification from the signed GitHub webhook: ${c.type}, ${c.severity} — ${c.reasons.join('; ')}.`,
      release.body?.trim(),
    ]
      .filter(Boolean)
      .join('\n\n')
      .slice(0, 5000);
    return {
      projectId: project.id,
      type: c.type,
      severity: c.severity,
      source: 'GITHUB',
      title:
        `${project.githubRepo} ${release.tag_name}${release.name?.trim() && release.name.trim() !== release.tag_name ? `: ${release.name.trim()}` : ''}`.slice(
          0,
          200,
        ),
      description,
      version: release.tag_name,
      previousVersion,
      sourceUrl: release.html_url,
      occurredAt: release.published_at
        ? new Date(release.published_at)
        : new Date(),
    };
  }

  /** An event for the same release version ("v2.0.0" = "2.0.0"), of either release type. */
  private async findSameRelease(projectId: string, tag: string) {
    const bare = tag.trim().replace(/^v/i, '');
    return this.prisma.client.event.findFirst({
      where: {
        projectId,
        type: { in: ['RELEASE', 'BREAKING_CHANGE'] },
        version: { in: [bare, `v${bare}`, `V${bare}`] },
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  /** Earlier versions: from NEXORA's own events, then the GitHub release list. */
  private async knownVersions(
    project: Project,
    tag: string,
  ): Promise<string[]> {
    const local = await this.prisma.client.event.findMany({
      where: {
        projectId: project.id,
        type: { in: ['RELEASE', 'BREAKING_CHANGE'] },
        version: { not: null },
        status: { not: 'FAILED' },
      },
      select: { version: true, previousVersion: true },
      take: 200,
    });
    const versions = local
      .flatMap((e) => [e.version!, e.previousVersion])
      .filter((v): v is string => Boolean(v) && v !== tag);
    const remote = await this.github.listReleases(
      project.githubOwner,
      project.githubRepo,
    );
    if (remote.ok)
      versions.push(
        ...remote.data
          .filter((r) => !r.draft && r.tagName !== tag)
          .map((r) => r.tagName),
      );
    return versions;
  }

  private advisoryEvent(
    project: Project,
    advisory: AdvisoryPayload,
  ): SystemEventInput {
    const affectedRange = advisoryAffectedRange(advisory, project.packageName);
    const severity =
      (advisory.severity && ADVISORY_SEVERITY[advisory.severity]) || 'MEDIUM';
    return {
      projectId: project.id,
      type: 'SECURITY_ADVISORY',
      severity,
      source: 'GITHUB',
      title: `${advisory.ghsa_id}: ${advisory.summary}`.slice(0, 200),
      description: [
        `From the signed GitHub webhook. Severity ${advisory.severity ?? 'not given (MEDIUM assumed)'}; vulnerable versions ${affectedRange ?? 'not given'}.`,
        advisory.description?.trim(),
      ]
        .filter(Boolean)
        .join('\n\n')
        .slice(0, 5000),
      externalId: advisory.ghsa_id.toUpperCase(),
      affectedRange,
      sourceUrl: advisory.html_url,
      occurredAt: advisory.published_at
        ? new Date(advisory.published_at)
        : new Date(),
    };
  }
}
