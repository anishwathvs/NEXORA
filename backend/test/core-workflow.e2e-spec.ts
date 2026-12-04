import type { INestApplication } from '@nestjs/common';
import { Wallet } from 'ethers';
import type { App } from 'supertest/types.js';
import { ChainReactionService } from '../src/modules/chain-reaction/chain-reaction.service.js';
import { EscrowService } from '../src/modules/escrow/escrow.service.js';
import { ExecutionsService } from '../src/modules/executions/executions.service.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import {
  ADMIN_PRIVATE_KEY,
  api,
  createTestApp,
  hasTestDatabase,
  resetDatabase,
  signIn,
  type FakeGithubService,
  type TestUser,
} from './helpers.js';

/**
 * Phase 2 acceptance tests. One realistic scenario, run in order, through the
 * HTTP API against a real PostgreSQL database:
 *
 *   core  ← app  ← leaf      (arrows point from dependent to dependency)
 *
 * alice maintains core, bob maintains app, carol maintains leaf, erin is
 * added as a second core maintainer, dave is unrelated, admin is a platform
 * admin. Blockchain confirmations are not available yet; where a test needs
 * one it calls the internal integration hook directly, standing in for the
 * future chain listener.
 */
const byFirst = (a: unknown[], b: unknown[]) =>
  String(a[0]).localeCompare(String(b[0]));

describe.skipIf(!hasTestDatabase)('NEXORA core workflow (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let github: FakeGithubService;
  let alice: TestUser,
    bob: TestUser,
    carol: TestUser,
    dave: TestUser,
    erin: TestUser,
    admin: TestUser;
  const ids: Record<string, string> = {};

  const commitmentBody = (overrides: Record<string, unknown> = {}) => ({
    title: 'Fund app migration to core v2',
    sponsorProjectId: ids.core,
    upstreamProjectId: ids.core,
    downstreamProjectId: ids.app,
    trigger: { eventType: 'BREAKING_CHANGE' },
    conditions: {
      minSeverity: 'HIGH',
      requireMajorVersionBump: true,
      requiredApprovals: 2,
      deadlineDays: 30,
    },
    action: { amount: '1000', tokenSymbol: 'usdc' },
    ...overrides,
  });

  beforeAll(async () => {
    ({ app, prisma, github } = await createTestApp());
    await resetDatabase(prisma);
    [alice, bob, carol, dave, erin] = await Promise.all([
      signIn(app),
      signIn(app),
      signIn(app),
      signIn(app),
      signIn(app),
    ]);
    admin = await signIn(app, new Wallet(ADMIN_PRIVATE_KEY));
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('authentication', () => {
    it('issues tokens only for valid, unused wallet signatures', async () => {
      const wallet = Wallet.createRandom();
      const address = wallet.address.toLowerCase();
      const nonce = await api(app)
        .post('/auth/nonce', { walletAddress: address })
        .expect(200);
      const otherSignature = await Wallet.createRandom().signMessage(
        nonce.body.message,
      );
      await api(app)
        .post('/auth/verify', {
          walletAddress: address,
          nonce: nonce.body.nonce,
          signature: otherSignature,
        })
        .expect(401);

      const signature = await wallet.signMessage(nonce.body.message);
      await api(app)
        .post('/auth/verify', {
          walletAddress: address,
          nonce: nonce.body.nonce,
          signature,
        })
        .expect(200);
      // Replay of the same nonce is rejected.
      await api(app)
        .post('/auth/verify', {
          walletAddress: address,
          nonce: nonce.body.nonce,
          signature,
        })
        .expect(401);
    });

    it('grants ADMIN only to configured wallets and enforces roles', async () => {
      expect(
        (await api(app, admin).get('/auth/me').expect(200)).body.role,
      ).toBe('ADMIN');
      expect(
        (await api(app, alice).get('/auth/me').expect(200)).body.role,
      ).toBe('USER');
      await api(app, alice)
        .patch(`/users/${bob.id}/role`, { role: 'ADMIN' })
        .expect(403);
      await api(app).get('/users/me').expect(401);
      const profile = await api(app, alice)
        .patch('/users/me', {
          displayName: 'Alice',
          githubUsername: 'alice-dev',
        })
        .expect(200);
      expect(profile.body.displayName).toBe('Alice');
    });
  });

  describe('1. project registration', () => {
    it('registers projects from GitHub repository URLs and retrieves them', async () => {
      const core = await api(app, alice)
        .post('/projects', {
          repositoryUrl: 'https://github.com/Nexora-Test/core',
          ecosystem: 'NPM',
          packageName: '@nexora-test/core',
          description: 'Core library',
        })
        .expect(201);
      expect(core.body).toMatchObject({
        githubFullName: 'nexora-test/core',
        githubOwner: 'Nexora-Test',
        name: 'core',
        ownerId: alice.id,
      });
      ids.core = core.body.id;

      ids.app = (
        await api(app, bob)
          .post('/projects', {
            repositoryUrl: 'https://github.com/nexora-test/app.git',
            name: 'App',
            payoutAddress: '0x000000000000000000000000000000000000dEaD',
          })
          .expect(201)
      ).body.id;
      ids.leaf = (
        await api(app, carol)
          .post('/projects', {
            repositoryUrl: 'https://github.com/nexora-test/leaf',
          })
          .expect(201)
      ).body.id;

      const fetched = await api(app, dave)
        .get(`/projects/${ids.core}`)
        .expect(200);
      expect(fetched.body.maintainers).toHaveLength(1);
      expect(fetched.body.maintainers[0]).toMatchObject({
        role: 'OWNER',
        userId: alice.id,
      });

      const search = await api(app, dave)
        .get('/projects?search=nexora-test')
        .expect(200);
      expect(search.body.total).toBe(3);
    });

    it('rejects duplicates, invalid URLs and unauthorised changes', async () => {
      await api(app, dave)
        .post('/projects', {
          repositoryUrl: 'https://github.com/nexora-test/CORE/',
        })
        .expect(409);
      await api(app, dave)
        .post('/projects', {
          repositoryUrl: 'https://gitlab.com/nexora-test/core',
        })
        .expect(400);
      await api(app, dave)
        .post('/projects', { repositoryUrl: 'https://github.com/nexora-test' })
        .expect(400);
      await api(app, dave)
        .patch(`/projects/${ids.core}`, { description: 'hijacked' })
        .expect(403);
      await api(app, alice)
        .patch(`/projects/${ids.core}`, { description: 'Core library v2' })
        .expect(200);
    });

    it('lets the owner add maintainers', async () => {
      await api(app, bob)
        .post(`/projects/${ids.core}/maintainers`, { userId: bob.id })
        .expect(403);
      const added = await api(app, alice)
        .post(`/projects/${ids.core}/maintainers`, {
          walletAddress: erin.address,
        })
        .expect(201);
      expect(added.body).toMatchObject({ role: 'MAINTAINER', userId: erin.id });
      const notes = await api(app, erin).get('/notifications').expect(200);
      expect(notes.body.items.map((n: { type: string }) => n.type)).toContain(
        'MAINTAINER_ADDED',
      );
    });
  });

  describe('2. dependencies', () => {
    it('creates dependencies declared by downstream maintainers', async () => {
      await api(app, alice)
        .post('/dependencies', {
          upstreamProjectId: ids.core,
          downstreamProjectId: ids.app,
        })
        .expect(403);
      ids.depAppCore = (
        await api(app, bob)
          .post('/dependencies', {
            upstreamProjectId: ids.core,
            downstreamProjectId: ids.app,
            versionRange: '^1.4.0',
          })
          .expect(201)
      ).body.id;
      ids.depLeafApp = (
        await api(app, carol)
          .post('/dependencies', {
            upstreamProjectId: ids.app,
            downstreamProjectId: ids.leaf,
          })
          .expect(201)
      ).body.id;
    });

    it('rejects self, duplicate and cyclic dependencies', async () => {
      await api(app, bob)
        .post('/dependencies', {
          upstreamProjectId: ids.app,
          downstreamProjectId: ids.app,
        })
        .expect(400);
      await api(app, bob)
        .post('/dependencies', {
          upstreamProjectId: ids.core,
          downstreamProjectId: ids.app,
        })
        .expect(409);
      const cycle = await api(app, alice)
        .post('/dependencies', {
          upstreamProjectId: ids.leaf,
          downstreamProjectId: ids.core,
        })
        .expect(409);
      expect(cycle.body.message).toMatch(/cycle/);
    });

    it('queries dependencies and graph data', async () => {
      const upstream = await api(app, dave)
        .get(`/dependencies?projectId=${ids.app}&direction=upstream`)
        .expect(200);
      expect(upstream.body.items).toHaveLength(1);
      expect(upstream.body.items[0].upstreamProject.id).toBe(ids.core);

      const graph = await api(app, dave)
        .get(`/dependencies/graph?rootProjectId=${ids.app}`)
        .expect(200);
      expect(graph.body.nodes).toHaveLength(3);
      expect(graph.body.edges).toHaveLength(2);
      const depth = Object.fromEntries(
        graph.body.nodes.map((n: { id: string; data: { depth: number } }) => [
          n.id,
          n.data.depth,
        ]),
      );
      expect(depth).toEqual({ [ids.core]: -1, [ids.app]: 0, [ids.leaf]: 1 });
    });
  });

  describe('3. commitments', () => {
    it('validates WHEN / IF / THEN terms without writing', async () => {
      const ok = await api(app, alice)
        .post('/commitments/validate', commitmentBody())
        .expect(200);
      expect(ok.body).toMatchObject({
        valid: true,
        errors: [],
        dependencyId: ids.depAppCore,
      });
      expect(ok.body.summary).toMatch(
        /^WHEN core emits BREAKING_CHANGE IF severity ≥ HIGH/,
      );

      const noDependency = await api(app, alice)
        .post(
          '/commitments/validate',
          commitmentBody({ downstreamProjectId: ids.leaf }),
        )
        .expect(200);
      expect(noDependency.body.valid).toBe(false);
      expect(noDependency.body.errors.join()).toMatch(/direct dependency/);

      const badCondition = await api(app, alice)
        .post(
          '/commitments/validate',
          commitmentBody({ trigger: { eventType: 'SECURITY_ADVISORY' } }),
        )
        .expect(200);
      expect(badCondition.body.errors.join()).toMatch(
        /requireMajorVersionBump/,
      );

      await api(app, alice)
        .post(
          '/commitments/validate',
          commitmentBody({ action: { amount: '-5', tokenSymbol: 'USDC' } }),
        )
        .expect(400);
      expect(await prisma.client.commitment.count()).toBe(0);
    });

    it('creates commitments for sponsor maintainers only', async () => {
      await api(app, dave).post('/commitments', commitmentBody()).expect(403);
      const invalid = await api(app, alice)
        .post('/commitments', commitmentBody({ downstreamProjectId: ids.leaf }))
        .expect(400);
      expect(invalid.body.errors).toBeDefined();

      const c1 = await api(app, alice)
        .post('/commitments', commitmentBody())
        .expect(201);
      expect(c1.body).toMatchObject({
        status: 'DRAFT',
        fundingStatus: 'UNFUNDED',
        tokenSymbol: 'USDC',
        amount: '1000',
      });
      ids.c1 = c1.body.id;

      ids.c3 = (
        await api(app, alice)
          .post(
            '/commitments',
            commitmentBody({
              title: 'Security patch support',
              trigger: { eventType: 'SECURITY_ADVISORY' },
              conditions: { requiredApprovals: 1, deadlineDays: 14 },
              action: { amount: '200', tokenSymbol: 'USDC' },
            }),
          )
          .expect(201)
      ).body.id;

      // Chain reaction target: when app completes a migration, fund leaf's.
      ids.c2 = (
        await api(app, bob)
          .post('/commitments', {
            title: 'Fund leaf after app migrates',
            sponsorProjectId: ids.app,
            upstreamProjectId: ids.app,
            downstreamProjectId: ids.leaf,
            trigger: { eventType: 'MIGRATION_COMPLETED' },
            conditions: { requiredApprovals: 1, deadlineDays: 21 },
            action: {
              amount: '250',
              tokenSymbol: 'USDC',
              recipientAddress: '0x1111111111111111111111111111111111111111',
            },
          })
          .expect(201)
      ).body.id;
    });

    it('enforces valid state transitions', async () => {
      for (const id of [ids.c1, ids.c2, ids.c3]) {
        await api(app, id === ids.c2 ? bob : alice)
          .post(`/commitments/${id}/activate`)
          .expect(200);
      }
      await api(app, alice).post(`/commitments/${ids.c1}/activate`).expect(409);
      await api(app, alice)
        .patch(`/commitments/${ids.c1}`, { title: 'Edited after activation' })
        .expect(409);

      const draft = await api(app, alice)
        .post(
          '/commitments',
          commitmentBody({
            title: 'To be cancelled',
            trigger: { eventType: 'DEPRECATION' },
            conditions: { deadlineDays: 10 },
          }),
        )
        .expect(201);
      await api(app, bob)
        .post(`/commitments/${draft.body.id}/cancel`)
        .expect(403);
      await api(app, alice)
        .post(`/commitments/${draft.body.id}/cancel`)
        .expect(200);
      const reactivate = await api(app, alice)
        .post(`/commitments/${draft.body.id}/activate`)
        .expect(409);
      expect(reactivate.body.message).toMatch(/CANCELLED/);
    });
  });

  describe('4–6. events, duplicates and risk', () => {
    let riskBefore: number;

    it('scores risk from database records before any incident', async () => {
      const risk = await api(app, dave)
        .get(`/projects/${ids.app}/risk`)
        .expect(200);
      riskBefore = risk.body.score;
      const incidents = risk.body.factors.find(
        (f: { key: string }) => f.key === 'activeIncidents',
      );
      expect(incidents.value).toBe(0);
    });

    it('registers events for maintainers only and identifies affected projects', async () => {
      const body = {
        projectId: ids.core,
        type: 'BREAKING_CHANGE',
        severity: 'HIGH',
        title: 'core v2.0.0 removes legacy API',
        version: '2.0.0',
        previousVersion: '1.4.2',
        externalId: 'release-2.0.0',
      };
      await api(app, bob).post('/events', body).expect(403);
      const registered = await api(app, alice)
        .post('/events', body)
        .expect(201);
      expect(registered.body.status).toBe('RECEIVED');
      ids.event = registered.body.id;

      const processed = await api(app, alice)
        .post(`/events/${ids.event}/process`)
        .expect(200);
      expect(processed.body.status).toBe('PROCESSED');
      const impact = processed.body.impactSummary;
      expect(
        impact.affectedProjects.map(
          (p: { projectId: string; depth: number }) => [p.projectId, p.depth],
        ),
      ).toEqual([
        [ids.app, 1],
        [ids.leaf, 2],
      ]);
      expect(impact.triggeredCommitmentIds).toEqual([ids.c1]);
      const c3Evaluation = impact.evaluatedCommitments.find(
        (e: { commitmentId: string }) => e.commitmentId === ids.c3,
      );
      expect(c3Evaluation.eligible).toBe(false);

      const c1 = await api(app, dave).get(`/commitments/${ids.c1}`).expect(200);
      expect(c1.body).toMatchObject({
        status: 'TRIGGERED',
        triggeredByEventId: ids.event,
      });
      expect(new Date(c1.body.deadlineAt).getTime()).toBeGreaterThan(
        Date.now() + 29 * 86400000,
      );
      expect(
        (await api(app, dave).get(`/commitments/${ids.c3}`).expect(200)).body
          .status,
      ).toBe('ACTIVE');

      const bobNotes = await api(app, bob)
        .get('/notifications?unreadOnly=true')
        .expect(200);
      expect(bobNotes.body.items.map((n: { type: string }) => n.type)).toEqual(
        expect.arrayContaining([
          'EVENT_AFFECTS_PROJECT',
          'COMMITMENT_TRIGGERED',
        ]),
      );
    });

    it('5. rejects duplicate events and duplicate processing safely', async () => {
      const duplicate = await api(app, alice)
        .post('/events', {
          projectId: ids.core,
          type: 'BREAKING_CHANGE',
          severity: 'CRITICAL',
          title: 'Same release, different wording',
          externalId: 'RELEASE-2.0.0',
        })
        .expect(409);
      expect(duplicate.body.existingEventId).toBe(ids.event);
      await api(app, alice).post(`/events/${ids.event}/process`).expect(409);

      const deprecation = await api(app, alice)
        .post('/events', {
          projectId: ids.core,
          type: 'DEPRECATION',
          severity: 'LOW',
          title: 'Deprecate v1 config format',
        })
        .expect(201);
      const results = await Promise.all([
        api(app, alice).post(`/events/${deprecation.body.id}/process`),
        api(app, alice).post(`/events/${deprecation.body.id}/process`),
        api(app, alice).post(`/events/${deprecation.body.id}/process`),
      ]);
      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
        200, 409, 409,
      ]);
      expect(
        await prisma.client.auditLog.count({
          where: { entityId: deprecation.body.id, action: 'event.processed' },
        }),
      ).toBe(1);
    });

    it('6. recalculates risk from live events, commitments and escrow', async () => {
      const after = await api(app, dave)
        .get(`/projects/${ids.app}/risk`)
        .expect(200);
      expect(after.body.score).toBeGreaterThan(riskBefore);
      const factor = (
        body: {
          factors: {
            key: string;
            value: number;
            evidence: Record<string, unknown>;
          }[];
        },
        key: string,
      ) => body.factors.find((f) => f.key === key)!;
      expect(
        factor(after.body, 'activeIncidents').evidence.unresolvedEventIds,
      ).toContain(ids.event);
      expect(factor(after.body, 'escrowFunding').value).toBe(1);

      // Escrow deposit: pending records do not count…
      const deposit = await api(app, alice)
        .post('/escrow/deposits', {
          commitmentId: ids.c1,
          amount: '1000',
          txHash: `0x${'ab'.repeat(32)}`,
          fromAddress: alice.address,
        })
        .expect(201);
      expect(deposit.body.status).toBe('PENDING_CONFIRMATION');
      await api(app, dave)
        .post('/escrow/deposits', {
          commitmentId: ids.c1,
          amount: '1',
          txHash: `0x${'cd'.repeat(32)}`,
          fromAddress: dave.address,
        })
        .expect(403);
      await api(app, alice)
        .post('/escrow/deposits', {
          commitmentId: ids.c1,
          amount: '1',
          txHash: `0x${'ab'.repeat(32)}`,
          fromAddress: alice.address,
        })
        .expect(409);
      const pending = await api(app, dave)
        .get(`/commitments/${ids.c1}/funding`)
        .expect(200);
      expect(pending.body).toMatchObject({
        confirmedAmount: '0',
        pendingAmount: '1000',
        fundingGap: '1000',
        fundingStatus: 'UNFUNDED',
      });

      // …until the chain listener confirms them (no HTTP route can do this).
      await app
        .get(EscrowService)
        .confirmRecord(deposit.body.id, { blockNumber: 123n });
      const funded = await api(app, dave)
        .get(`/commitments/${ids.c1}/funding`)
        .expect(200);
      expect(funded.body).toMatchObject({
        confirmedAmount: '1000',
        fundingGap: '0',
        fundingStatus: 'FUNDED',
      });

      const afterFunding = await api(app, dave)
        .get(`/projects/${ids.app}/risk`)
        .expect(200);
      expect(factor(afterFunding.body, 'escrowFunding').value).toBe(0.5); // c1 fully funded, c3 unfunded
      expect(afterFunding.body.score).toBeLessThan(after.body.score);
    });
  });

  describe('7. what-if simulation', () => {
    async function snapshot() {
      const db = prisma.client;
      const [
        commitments,
        events,
        executions,
        escrow,
        notifications,
        audit,
        migrations,
      ] = await Promise.all([
        db.commitment.findMany({
          orderBy: { id: 'asc' },
          select: {
            id: true,
            status: true,
            updatedAt: true,
            fundedAmount: true,
          },
        }),
        db.event.count(),
        db.execution.count(),
        db.escrowRecord.count(),
        db.notification.count(),
        db.auditLog.count(),
        db.migrationPR.count(),
      ]);
      return JSON.stringify({
        commitments,
        events,
        executions,
        escrow,
        notifications,
        audit,
        migrations,
      });
    }

    it('computes affected projects, eligible commitments and funding gaps without changing data', async () => {
      ids.c5 = (
        await api(app, alice)
          .post(
            '/commitments',
            commitmentBody({
              title: 'Deprecation migration support',
              trigger: { eventType: 'DEPRECATION' },
              conditions: {
                minSeverity: 'MEDIUM',
                requiredApprovals: 1,
                deadlineDays: 20,
              },
              action: { amount: '300', tokenSymbol: 'USDC' },
            }),
          )
          .expect(201)
      ).body.id;
      await api(app, alice).post(`/commitments/${ids.c5}/activate`).expect(200);

      const before = await snapshot();
      const result = await api(app, dave)
        .post('/simulations/incidents', {
          projectId: ids.core,
          eventType: 'DEPRECATION',
          severity: 'HIGH',
        })
        .expect(200);
      expect(await snapshot()).toBe(before);

      expect(result.body).toMatchObject({ simulated: true, persisted: false });
      expect(result.body.summary.affectedProjectCount).toBe(2);
      const eligible = result.body.commitments.filter(
        (c: { eligible: boolean }) => c.eligible,
      );
      expect(
        eligible
          .map((c: { commitmentId: string; stage: number }) => [
            c.commitmentId,
            c.stage,
          ])
          .sort(byFirst),
      ).toEqual(
        [
          [ids.c5, 1],
          [ids.c2, 2],
        ].sort(byFirst),
      );
      expect(result.body.summary.fundingByToken).toEqual([
        {
          tokenSymbol: 'USDC',
          required: '550',
          funded: '0',
          fundingGap: '550',
        },
      ]);
      const c1 = result.body.commitments.find(
        (c: { commitmentId: string }) => c.commitmentId === ids.c1,
      );
      expect(c1).toBeUndefined(); // already triggered, not part of a new incident

      const low = await api(app, dave)
        .post('/simulations/incidents', {
          projectId: ids.core,
          eventType: 'DEPRECATION',
          severity: 'LOW',
          includeCascade: false,
        })
        .expect(200);
      expect(low.body.summary.eligibleCommitmentCount).toBe(0);
      expect(low.body.summary.uncoveredProjectIds.sort()).toEqual(
        [ids.app, ids.leaf].sort(),
      );
      expect(await snapshot()).toBe(before);
    });
  });

  describe('8–9. migration evidence and approvals', () => {
    it('stores PR submissions with GitHub metadata for downstream maintainers only', async () => {
      github.pulls.set('nexora-test/app#42', {
        title: 'Migrate to core v2',
        state: 'closed',
        merged: true,
        mergedAt: '2026-12-01T10:00:00Z',
        headSha: 'a'.repeat(40),
        author: 'bob-dev',
        htmlUrl: 'https://github.com/nexora-test/app/pull/42',
        baseRef: 'main',
        additions: 120,
        deletions: 80,
        changedFiles: 7,
        reviews: { approved: 1, changesRequested: 0, commented: 2 },
      });
      await api(app, carol)
        .post(`/commitments/${ids.c1}/migrations`, {
          prUrl: 'https://github.com/nexora-test/app/pull/42',
        })
        .expect(403);
      await api(app, bob)
        .post(`/commitments/${ids.c1}/migrations`, {
          prUrl: 'https://github.com/nexora-test/core/pull/7',
        })
        .expect(400);
      await api(app, bob)
        .post(`/commitments/${ids.c1}/migrations`, {
          prUrl: 'https://github.com/nexora-test/app/issues/42',
        })
        .expect(400);
      await api(app, bob)
        .post(`/commitments/${ids.c3}/migrations`, {
          prUrl: 'https://github.com/nexora-test/app/pull/42',
        })
        .expect(409);

      const submitted = await api(app, bob)
        .post(`/commitments/${ids.c1}/migrations`, {
          prUrl: 'https://github.com/nexora-test/app/pull/42/',
          notes: 'All call sites updated',
        })
        .expect(201);
      expect(submitted.body).toMatchObject({
        prUrl: 'https://github.com/nexora-test/app/pull/42',
        prNumber: 42,
        repositoryFullName: 'nexora-test/app',
        reviewStatus: 'PENDING_REVIEW',
        metadataStatus: 'FETCHED',
        merged: true,
        githubAuthor: 'bob-dev',
        title: 'Migrate to core v2',
      });
      expect(submitted.body.metadata.reviews).toEqual({
        approved: 1,
        changesRequested: 0,
        commented: 2,
      });
      ids.pr = submitted.body.id;
      expect(
        (await api(app, dave).get(`/commitments/${ids.c1}`).expect(200)).body
          .status,
      ).toBe('MIGRATION_SUBMITTED');
      await api(app, bob)
        .post(`/commitments/${ids.c1}/migrations`, {
          prUrl: 'https://github.com/nexora-test/app/pull/43',
        })
        .expect(409);
    });

    it('8. rejects reviews from unauthorised maintainers', async () => {
      const review = { decision: 'APPROVE' };
      const submitter = await api(app, bob)
        .post(`/migrations/${ids.pr}/approvals`, review)
        .expect(403);
      expect(submitter.body.message).toMatch(/own submission/);
      await api(app, carol)
        .post(`/migrations/${ids.pr}/approvals`, review)
        .expect(403); // maintains an unrelated project
      await api(app, dave)
        .post(`/migrations/${ids.pr}/approvals`, review)
        .expect(403);
      await api(app, admin)
        .post(`/migrations/${ids.pr}/approvals`, review)
        .expect(403); // no admin bypass

      // A core maintainer who also maintains the downstream project has a conflict of interest.
      await api(app, bob)
        .post(`/projects/${ids.app}/maintainers`, { userId: erin.id })
        .expect(201);
      const conflicted = await api(app, erin)
        .post(`/migrations/${ids.pr}/approvals`, review)
        .expect(403);
      expect(conflicted.body.message).toMatch(/downstream/);
      await api(app, bob)
        .delete(`/projects/${ids.app}/maintainers/${erin.id}`)
        .expect(200);

      expect(await prisma.client.approval.count()).toBe(0);
    });

    it('9. stores authorised approvals and creates a pending execution at the threshold', async () => {
      await api(app, alice)
        .post(`/migrations/${ids.pr}/approvals`, {
          decision: 'REQUEST_CHANGES',
        })
        .expect(400);
      const first = await api(app, alice)
        .post(`/migrations/${ids.pr}/approvals`, {
          decision: 'APPROVE',
          comment: 'LGTM',
        })
        .expect(201);
      expect(first.body.approval).toMatchObject({
        approverId: alice.id,
        approverProjectId: ids.core,
        decision: 'APPROVE',
      });
      expect(first.body.migration.reviewStatus).toBe('PENDING_REVIEW');
      expect(first.body.execution).toBeNull();

      const second = await api(app, erin)
        .post(`/migrations/${ids.pr}/approvals`, { decision: 'APPROVE' })
        .expect(201);
      expect(second.body.migration.reviewStatus).toBe('APPROVED');
      expect(second.body.execution).toMatchObject({
        status: 'PENDING',
        amount: '1000',
        tokenSymbol: 'USDC',
        recipientAddress: '0x000000000000000000000000000000000000dead',
        chainId: 80002,
        txHash: null,
      });
      ids.execution = second.body.execution.id;
      await api(app, erin)
        .post(`/migrations/${ids.pr}/approvals`, { decision: 'APPROVE' })
        .expect(409);

      const stored = await api(app, dave)
        .get(`/migrations/${ids.pr}`)
        .expect(200);
      expect(
        stored.body.approvals
          .map((a: { approverId: string }) => a.approverId)
          .sort(),
      ).toEqual([alice.id, erin.id].sort());
      expect(
        (await api(app, dave).get(`/commitments/${ids.c1}`).expect(200)).body
          .status,
      ).toBe('APPROVED');
    });
  });

  describe('10. execution history and chain reaction', () => {
    it('lists execution history', async () => {
      const history = await api(app, dave)
        .get(`/executions?commitmentId=${ids.c1}`)
        .expect(200);
      expect(history.body.total).toBe(1);
      expect(history.body.items[0]).toMatchObject({
        id: ids.execution,
        status: 'PENDING',
      });
      const one = await api(app, dave)
        .get(`/executions/${ids.execution}`)
        .expect(200);
      expect(one.body.migrationPr.id).toBe(ids.pr);
      // Approvals carry the reviewer's public identity, never private fields.
      const approver = one.body.migrationPr.approvals[0].approver;
      expect(approver.walletAddress).toMatch(/^0x[0-9a-f]{40}$/);
      expect(Object.keys(approver).sort()).toEqual([
        'displayName',
        'githubUsername',
        'id',
        'walletAddress',
      ]);
    });

    it('does not react to unconfirmed executions', async () => {
      await expect(
        app.get(ChainReactionService).handleConfirmedExecution(ids.execution),
      ).rejects.toThrow(/confirmed on-chain/);
      expect(
        (await api(app, dave).get(`/commitments/${ids.c2}`).expect(200)).body
          .status,
      ).toBe('ACTIVE');
    });

    it('activates eligible downstream commitments once an execution is confirmed', async () => {
      // Stand-in for the future chain listener: submit, then confirm.
      const executions = app.get(ExecutionsService);
      const txHash = `0x${'ef'.repeat(32)}`;
      await executions.markSubmitted(ids.execution, txHash);
      expect(
        (await api(app, dave).get(`/commitments/${ids.c1}`).expect(200)).body
          .status,
      ).toBe('EXECUTING');
      const { reaction } = await executions.markConfirmed(ids.execution, {
        blockNumber: 456n,
      });
      expect(reaction.triggeredCommitmentIds).toEqual([ids.c2]);

      const c2 = await api(app, dave).get(`/commitments/${ids.c2}`).expect(200);
      expect(c2.body.status).toBe('TRIGGERED');
      expect(c2.body.triggeredByEvent.type).toBe('MIGRATION_COMPLETED');

      // Idempotent: a repeated reaction reuses the event and triggers nothing new.
      const again = await app
        .get(ChainReactionService)
        .handleConfirmedExecution(ids.execution);
      expect(again).toMatchObject({
        eventId: reaction.eventId,
        eventCreated: false,
        triggeredCommitmentIds: [ids.c2],
      });
      expect(
        await prisma.client.event.count({
          where: { type: 'MIGRATION_COMPLETED' },
        }),
      ).toBe(1);

      const history = await api(app, dave)
        .get(`/executions?projectId=${ids.core}&status=CONFIRMED`)
        .expect(200);
      expect(history.body.items[0]).toMatchObject({
        id: ids.execution,
        txHash,
        blockNumber: '456',
      });
      const detail = await api(app, dave)
        .get(`/executions/${ids.execution}`)
        .expect(200);
      expect(detail.body.reactionEvents).toHaveLength(1);
    });

    it('records a complete audit trail', async () => {
      const trail = await api(app, dave)
        .get(`/commitments/${ids.c1}/audit`)
        .expect(200);
      expect(trail.body.map((e: { action: string }) => e.action)).toEqual([
        'commitment.created',
        'commitment.activated',
        'commitment.triggered',
        'commitment.migration_submitted',
        'commitment.approved',
        'commitment.execution_submitted',
        'commitment.executed',
      ]);
      expect(trail.body[0].actor.id).toBe(alice.id);
      const prTrail = await api(app, dave)
        .get(`/audit?entityType=MigrationPR&entityId=${ids.pr}`)
        .expect(200);
      expect(prTrail.body[0].action).toBe('migration.submitted');
    });
  });
});
