import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  projectWebhookSecret,
  signWebhookBody,
} from '../src/modules/event-adapter/webhook-signature.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import {
  api,
  createTestApp,
  hasTestDatabase,
  resetDatabase,
  signIn,
  type FakeGithubService,
  type TestUser,
} from './helpers.js';

/**
 * Event adapter: signed GitHub webhooks → events → version-aware impact →
 * commitments. Library A (core) has three dependents:
 *
 *   core ← app   (^1.4.0: on the 1.x line)      ← leaf (transitive)
 *   core ← next  (^2.0.0: already on 2.x)
 */
const MASTER = 'e2e-webhook-master-0123456789abcdef0123456789';

describe.skipIf(!hasTestDatabase)('Event adapter (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let github: FakeGithubService;
  let alice: TestUser, bob: TestUser, carol: TestUser, dave: TestUser;
  const ids: Record<string, string> = {};
  let deliveryCounter = 0;

  const releasePayload = (tag: string, over: Record<string, unknown> = {}) => ({
    action: 'published',
    release: {
      id: 1000 + deliveryCounter,
      tag_name: tag,
      name: `Core ${tag}`,
      body: 'Critical: removes the legacy client API.',
      html_url: `https://github.com/acme/core/releases/tag/${tag}`,
      draft: false,
      prerelease: false,
      published_at: '2026-12-01T10:00:00Z',
      ...over,
    },
    repository: { id: 4242, full_name: 'acme/core' },
  });

  function deliver(
    body: unknown,
    {
      event = 'release',
      delivery = `delivery-${++deliveryCounter}`,
      secret = projectWebhookSecret(MASTER, ids.core!),
      signature,
      contentType = 'application/json',
    }: {
      event?: string;
      delivery?: string;
      secret?: string;
      signature?: string | null;
      contentType?: string;
    } = {},
  ) {
    const raw = typeof body === 'string' ? body : JSON.stringify(body);
    let r = request(app.getHttpServer())
      .post('/api/webhooks/github')
      .set('Content-Type', contentType)
      .set('X-GitHub-Event', event)
      .set('X-GitHub-Delivery', delivery);
    const sig =
      signature === undefined ? signWebhookBody(secret, raw) : signature;
    if (sig !== null) r = r.set('X-Hub-Signature-256', sig);
    return r.send(raw);
  }

  beforeAll(async () => {
    ({ app, prisma, github } = await createTestApp());
    await resetDatabase(prisma);
    [alice, bob, carol, dave] = await Promise.all([
      signIn(app),
      signIn(app),
      signIn(app),
      signIn(app),
    ]);
    const register = async (
      user: TestUser,
      repo: string,
      extra: object = {},
    ) => {
      const r = await api(app, user).post('/projects', {
        repositoryUrl: `https://github.com/acme/${repo}`,
        payoutAddress: user.address,
        ...extra,
      });
      if (r.status !== 201) throw new Error(JSON.stringify(r.body));
      return r.body.id as string;
    };
    ids.core = await register(alice, 'core', {
      packageName: '@acme/core',
      ecosystem: 'NPM',
    });
    ids.app = await register(bob, 'app');
    ids.next = await register(carol, 'next');
    ids.leaf = await register(dave, 'leaf');
    await api(app, bob)
      .post('/dependencies', {
        upstreamProjectId: ids.core,
        downstreamProjectId: ids.app,
        versionRange: '^1.4.0',
      })
      .expect(201);
    await api(app, carol)
      .post('/dependencies', {
        upstreamProjectId: ids.core,
        downstreamProjectId: ids.next,
        versionRange: '^2.0.0',
      })
      .expect(201);
    await api(app, dave)
      .post('/dependencies', {
        upstreamProjectId: ids.app,
        downstreamProjectId: ids.leaf,
        versionRange: '^3.0.0',
      })
      .expect(201);

    // Project B and the already-migrated project each commit to a migration.
    const commit = async (user: TestUser, downstream: string) => {
      const c = await api(app, user).post('/commitments', {
        title: `Migrate ${downstream === ids.app ? 'app' : 'next'} to core v2`,
        sponsorProjectId: downstream,
        upstreamProjectId: ids.core,
        downstreamProjectId: downstream,
        trigger: { eventType: 'BREAKING_CHANGE' },
        conditions: {
          minSeverity: 'HIGH',
          requiredApprovals: 1,
          deadlineDays: 30,
        },
        action: { amount: '500', tokenSymbol: 'USDC' },
      });
      if (c.status !== 201) throw new Error(JSON.stringify(c.body));
      await api(app, user)
        .post(`/commitments/${c.body.id}/activate`)
        .expect(200);
      return c.body.id as string;
    };
    ids.appCommitment = await commit(bob, ids.app);
    ids.nextCommitment = await commit(carol, ids.next);

    for (const tag of ['v1.9.0', 'v2.0.0'])
      github.releases.set(`acme/core@${tag}`, {
        tagName: tag,
        draft: false,
        prerelease: false,
        publishedAt: '2026-12-01T10:00:00Z',
        htmlUrl: `https://github.com/acme/core/releases/tag/${tag}`,
      });
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('authentication of deliveries', () => {
    it('rejects unsigned, mis-signed and cross-project signatures, and stores nothing', async () => {
      await deliver(releasePayload('v2.0.0'), { signature: null }).expect(401);
      await deliver(releasePayload('v2.0.0'), {
        signature: `sha256=${'0'.repeat(64)}`,
      }).expect(401);
      // Signed with project app's own secret, but claiming to be core.
      await deliver(releasePayload('v2.0.0'), {
        secret: projectWebhookSecret(MASTER, ids.app!),
      }).expect(401);
      // A valid signature over a different body.
      const raw = JSON.stringify(releasePayload('v2.0.0'));
      await deliver(JSON.stringify(releasePayload('v9.0.0')), {
        signature: signWebhookBody(
          projectWebhookSecret(MASTER, ids.core!),
          raw,
        ),
      }).expect(401);
      expect(await prisma.client.webhookDelivery.count()).toBe(0);
      expect(await prisma.client.event.count()).toBe(0);
    });

    it('rejects malformed requests', async () => {
      await deliver('{not json').expect(400);
      await deliver(releasePayload('v2.0.0'), {
        contentType: 'application/x-www-form-urlencoded',
      }).expect(415);
      // An unregistered repository gets the same answer as a bad signature,
      // so unsigned requests cannot discover which repositories are registered.
      const unknown = await deliver({
        ...releasePayload('v2.0.0'),
        repository: { id: 1, full_name: 'acme/unknown' },
      }).expect(401);
      const badSignature = await deliver(releasePayload('v2.0.0'), {
        signature: `sha256=${'0'.repeat(64)}`,
      }).expect(401);
      expect(unknown.body).toEqual(badSignature.body);
      await deliver({ zen: 'no repository' }).expect(400);
      // Signed, but not a valid release payload.
      await deliver({
        action: 'published',
        repository: { id: 4242, full_name: 'acme/core' },
        release: { tag_name: 'v2' },
      }).expect(400);
      await request(app.getHttpServer())
        .post('/api/webhooks/github')
        .set('Content-Type', 'application/json')
        .set('X-GitHub-Event', 'release')
        .send('{}')
        .expect(400);
      expect(await prisma.client.event.count()).toBe(0);
    });

    it('answers a signed ping', async () => {
      const r = await deliver(
        {
          zen: 'Design for failure.',
          hook_id: 1,
          repository: { id: 4242, full_name: 'acme/core' },
        },
        { event: 'ping' },
      ).expect(202);
      expect(r.body.status).toBe('pong');
    });
  });

  describe('a signed critical release of Library A', () => {
    let eventId: string;

    it('becomes a GitHub-verified event with a documented classification', async () => {
      const r = await deliver(releasePayload('v2.0.0'), {
        delivery: 'release-v2',
      }).expect(202);
      expect(r.body).toMatchObject({
        status: 'processed',
        deliveryId: 'release-v2',
      });
      eventId = r.body.eventId;
      const event = (
        await api(app, alice).get(`/events/${eventId}`).expect(200)
      ).body;
      expect(event).toMatchObject({
        source: 'GITHUB',
        type: 'BREAKING_CHANGE',
        severity: 'CRITICAL',
        version: 'v2.0.0',
        previousVersion: '1.9.0',
        status: 'PROCESSED',
        verificationStatus: 'VERIFIED',
        registeredById: null,
      });
      expect(event.description).toContain('major version 1 → 2');
      expect(event.description).toContain('call it critical');
    });

    it('works out which dependents are affected, by version range', async () => {
      const event = (
        await api(app, alice).get(`/events/${eventId}`).expect(200)
      ).body;
      const summary = event.impactSummary;
      type Impacted = { projectId: string; reason: string };
      const byId = (list: Impacted[], id: string): Impacted => {
        const found = list.find((p) => p.projectId === id);
        if (!found) throw new Error(`${id} not listed`);
        return found;
      };
      expect(byId(summary.affectedProjects, ids.app!)).toMatchObject({
        verdict: 'AFFECTED',
        versionRange: '^1.4.0',
      });
      expect(byId(summary.affectedProjects, ids.app!).reason).toContain(
        'a migration is needed',
      );
      expect(byId(summary.unaffectedProjects, ids.next!)).toMatchObject({
        verdict: 'UNAFFECTED',
        versionRange: '^2.0.0',
      });
      expect(byId(summary.unaffectedProjects, ids.next!).reason).toContain(
        'already targets 2.x',
      );
      expect(byId(summary.affectedProjects, ids.leaf!)).toMatchObject({
        verdict: 'AFFECTED',
        viaProjectId: ids.app,
        depth: 2,
      });
    });

    it("triggers Project B's commitment and not the already-migrated project's", async () => {
      const appC = (
        await api(app, bob).get(`/commitments/${ids.appCommitment}`).expect(200)
      ).body;
      expect(appC).toMatchObject({
        status: 'TRIGGERED',
        triggeredByEventId: eventId,
      });
      const nextC = (
        await api(app, carol)
          .get(`/commitments/${ids.nextCommitment}`)
          .expect(200)
      ).body;
      expect(nextC.status).toBe('ACTIVE');
      const event = (
        await api(app, alice).get(`/events/${eventId}`).expect(200)
      ).body;
      const evaluation = event.impactSummary.evaluatedCommitments.find(
        (e: { commitmentId: string }) => e.commitmentId === ids.nextCommitment,
      );
      expect(evaluation.eligible).toBe(false);
      expect(evaluation.checks).toContainEqual(
        expect.objectContaining({ condition: 'versionImpact', passed: false }),
      );
      // Only maintainers of affected direct dependents are notified.
      const notes = await prisma.client.notification.findMany({
        where: { type: 'EVENT_AFFECTS_PROJECT' },
      });
      expect(notes.map((n) => n.userId).sort()).toEqual([bob.id].sort());
    });

    it('treats a redelivery as a duplicate and a same-release delivery as the same event', async () => {
      const again = await deliver(releasePayload('v2.0.0'), {
        delivery: 'release-v2',
      }).expect(202);
      expect(again.body).toMatchObject({ status: 'duplicate', eventId });
      const other = await deliver(releasePayload('v2.0.0'), {
        delivery: 'release-v2-resent',
      }).expect(202);
      expect(other.body.status).toBe('processed');
      expect(other.body.eventId).toBe(eventId);
      expect(other.body.detail).toContain('Matched existing event');
      expect(await prisma.client.event.count()).toBe(1);
      expect(
        await prisma.client.commitment.count({
          where: { triggeredByEventId: eventId },
        }),
      ).toBe(1);
      // A replayed delivery id with a different body is refused.
      await deliver(releasePayload('v2.0.1'), {
        delivery: 'release-v2',
      }).expect(409);
    });

    it('matches a manually registered release of the same version instead of duplicating it', async () => {
      const manual = (
        await api(app, alice)
          .post('/events', { projectId: ids.core, type: 'RELEASE', severity: 'MEDIUM', title: 'core 3.0', version: '3.0.0' })
          .expect(201)
      ).body;
      const r = await deliver(releasePayload('v3.0.0')).expect(202);
      expect(r.body.eventId).toBe(manual.id);
      expect(r.body.detail).toContain('(MANUAL)');
      const event = (await api(app, alice).get(`/events/${manual.id}`).expect(200)).body;
      // Still labelled manual: a webhook does not upgrade what a maintainer declared.
      expect(event).toMatchObject({ source: 'MANUAL', status: 'PROCESSED' });
      expect(await prisma.client.event.count({ where: { projectId: ids.core, version: { in: ['3.0.0', 'v3.0.0'] } } })).toBe(1);
    });

    it('records ignored deliveries and retries failed ones', async () => {
      const draft = await deliver(
        releasePayload('v3.0.0', { draft: true }),
      ).expect(202);
      expect(draft.body).toMatchObject({
        status: 'ignored',
        detail: 'Draft releases are not events',
      });

      const original = github.listReleases.bind(github);
      github.listReleases = async () => {
        throw new Error('GitHub is down');
      };
      await deliver(releasePayload('v2.1.0', { body: 'Adds a flag.' }), {
        delivery: 'flaky',
      }).expect(500);
      expect(
        await prisma.client.webhookDelivery.findUnique({
          where: { deliveryId: 'flaky' },
        }),
      ).toMatchObject({ status: 'FAILED', detail: 'GitHub is down' });
      github.listReleases = original;
      const retried = await deliver(
        releasePayload('v2.1.0', { body: 'Adds a flag.' }),
        { delivery: 'flaky' },
      ).expect(202);
      expect(retried.body.status).toBe('processed');
      expect(
        await prisma.client.webhookDelivery.findUnique({
          where: { deliveryId: 'flaky' },
        }),
      ).toMatchObject({ status: 'PROCESSED', attempts: 2 });
    });

    it('does not mark a signed release VERIFIED when the GitHub API cannot confirm it', async () => {
      const r = await deliver(releasePayload('v5.0.0')).expect(202);
      const event = (
        await api(app, alice).get(`/events/${r.body.eventId}`).expect(200)
      ).body;
      expect(event.verificationStatus).toBe('FAILED');
      expect(event.verificationDetail).toContain(
        'GitHub has no release v5.0.0',
      );
    });
  });

  describe('a signed repository security advisory', () => {
    it('affects only dependents whose range overlaps the vulnerable versions', async () => {
      const ghsa = 'GHSA-2222-3333-4444';
      github.advisories.set(`acme/core#${ghsa}`.toLowerCase(), {
        ghsaId: ghsa,
        state: 'published',
        severity: 'high',
        publishedAt: '2026-12-02T10:00:00Z',
        htmlUrl: `https://github.com/acme/core/security/advisories/${ghsa}`,
      });
      const r = await deliver(
        {
          action: 'published',
          repository: { id: 4242, full_name: 'acme/core' },
          repository_advisory: {
            ghsa_id: ghsa,
            severity: 'high',
            summary: 'Prototype pollution in the legacy client',
            html_url: `https://github.com/acme/core/security/advisories/${ghsa}`,
            published_at: '2026-12-02T10:00:00Z',
            vulnerabilities: [
              {
                package: { ecosystem: 'npm', name: '@acme/core' },
                vulnerable_version_range: '>= 1.0.0, < 1.9.1',
                patched_versions: '1.9.1',
              },
            ],
          },
        },
        { event: 'repository_advisory' },
      ).expect(202);
      const event = (
        await api(app, alice).get(`/events/${r.body.eventId}`).expect(200)
      ).body;
      expect(event).toMatchObject({
        type: 'SECURITY_ADVISORY',
        severity: 'HIGH',
        externalId: ghsa,
        affectedRange: '>= 1.0.0 < 1.9.1',
        verificationStatus: 'VERIFIED',
      });
      expect(
        event.impactSummary.affectedProjects.map(
          (p: { projectId: string }) => p.projectId,
        ),
      ).toContain(ids.app);
      expect(
        event.impactSummary.unaffectedProjects.map(
          (p: { projectId: string }) => p.projectId,
        ),
      ).toContain(ids.next);
    });
  });

  describe('webhook settings', () => {
    it("shows a project's secret and deliveries to its maintainers only", async () => {
      await api(app, bob).get(`/projects/${ids.core}/webhook`).expect(403);
      const s = (
        await api(app, alice).get(`/projects/${ids.core}/webhook`).expect(200)
      ).body;
      expect(s).toMatchObject({
        enabled: true,
        path: '/api/webhooks/github',
        contentType: 'application/json',
        events: ['release', 'repository_advisory'],
      });
      expect(s.secret).toBe(projectWebhookSecret(MASTER, ids.core!));
      expect(s.secretVersion).toBe(1);
      expect(
        s.deliveries.map((d: { deliveryId: string }) => d.deliveryId),
      ).toEqual(expect.arrayContaining(['release-v2', 'flaky']));
    });
  });

  describe('simulated events', () => {
    it('are labelled SIMULATED, processed off-chain and never verified', async () => {
      const e = (
        await api(app, alice)
          .post('/events', {
            projectId: ids.core,
            type: 'DEPRECATION',
            severity: 'LOW',
            title: 'Demo: core is deprecated',
            source: 'SIMULATED',
            process: true,
          })
          .expect(201)
      ).body;
      expect(e).toMatchObject({
        source: 'SIMULATED',
        status: 'PROCESSED',
        verificationStatus: 'UNVERIFIED',
      });
    });
  });

  describe('webhook secret rotation', () => {
    it('lets maintainers replace one project secret without affecting the others', async () => {
      const ping = (full_name: string, id: number, secret: string) =>
        deliver(
          { zen: 'Rotate.', hook_id: 1, repository: { id, full_name } },
          { event: 'ping', secret },
        );
      const v1 = projectWebhookSecret(MASTER, ids.core!);
      const appSecret = projectWebhookSecret(MASTER, ids.app!);
      await ping('acme/core', 4242, v1).expect(202);

      // Only the project's maintainers can rotate.
      await api(app, bob).post(`/projects/${ids.core}/webhook/rotate-secret`).expect(403);
      await request(app.getHttpServer())
        .post(`/api/projects/${ids.core}/webhook/rotate-secret`)
        .expect(401);

      const rotated = (
        await api(app, alice)
          .post(`/projects/${ids.core}/webhook/rotate-secret`)
          .expect(200)
      ).body;
      expect(rotated.secretVersion).toBe(2);
      expect(rotated.secret).toBe(projectWebhookSecret(MASTER, ids.core!, 2));
      expect(rotated.secret).not.toBe(v1);

      // The old secret stops working at once; the new one works.
      await ping('acme/core', 4242, v1).expect(401);
      await ping('acme/core', 4242, rotated.secret).expect(202);
      // Other projects keep their secret.
      const appRepoId = Number(
        (await prisma.client.project.findUniqueOrThrow({ where: { id: ids.app! } })).githubRepoId ?? 5151,
      );
      await ping('acme/app', appRepoId, appSecret).expect(202);

      // The audit log records the rotation, never a secret.
      const log = await prisma.client.auditLog.findFirstOrThrow({
        where: { action: 'project.webhook_secret_rotated', entityId: ids.core! },
      });
      expect(log.actorId).toBe(alice.id);
      expect(JSON.stringify(log)).not.toContain(rotated.secret);
      expect(JSON.stringify(log)).not.toContain(v1);
    });
  });
});
