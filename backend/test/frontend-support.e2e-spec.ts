import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types.js';
import { EscrowService } from '../src/modules/escrow/escrow.service.js';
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
 * Endpoints added for the web client: dashboard overview, batch risk,
 * MAINTAINER_ABANDONMENT triggers, the full-funding condition, "mine" and
 * "reviewable" list filters and reviewer eligibility.
 *
 *   lib ← svc      (owner: up maintains lib, down maintains svc, rev co-maintains lib)
 */
describe.skipIf(!hasTestDatabase)('Frontend support endpoints (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let github: FakeGithubService;
  let up: TestUser, down: TestUser, rev: TestUser, other: TestUser;
  const ids: Record<string, string> = {};

  const body = (overrides: Record<string, unknown> = {}) => ({
    title: 'Fund svc if lib is abandoned',
    sponsorProjectId: ids.lib,
    upstreamProjectId: ids.lib,
    downstreamProjectId: ids.svc,
    trigger: { eventType: 'MAINTAINER_ABANDONMENT' },
    conditions: { requiredApprovals: 1, deadlineDays: 14 },
    action: { amount: '250', tokenSymbol: 'USDC' },
    ...overrides,
  });

  beforeAll(async () => {
    ({ app, prisma, github } = await createTestApp());
    await resetDatabase(prisma);
    [up, down, rev, other] = await Promise.all([signIn(app), signIn(app), signIn(app), signIn(app)]);
    ids.lib = (await api(app, up).post('/projects', { repositoryUrl: 'https://github.com/fs-test/lib' }).expect(201)).body.id;
    ids.svc = (await api(app, down).post('/projects', { repositoryUrl: 'https://github.com/fs-test/svc' }).expect(201)).body.id;
    await api(app, up).post(`/projects/${ids.lib}/maintainers`, { walletAddress: rev.address }).expect(201);
    await api(app, down).post('/dependencies', { upstreamProjectId: ids.lib, downstreamProjectId: ids.svc }).expect(201);
  });

  afterAll(async () => {
    await app?.close();
  });

  it('reports dashboard counts from stored records', async () => {
    const res = await api(app, up).get('/overview').expect(200);
    expect(res.body.projects).toEqual({ active: 2, archived: 0, maintainedByMe: 1 });
    expect(res.body.dependencies.total).toBe(1);
    expect(res.body.commitments.byStatus).toEqual({});
    expect(res.body.escrow).toEqual([]);
    await api(app).get('/overview').expect(401);
  });

  it('accepts MAINTAINER_ABANDONMENT triggers and the full-funding condition', async () => {
    const created = await api(app, up)
      .post('/commitments', body({ conditions: { requiredApprovals: 1, deadlineDays: 14, requireFullFunding: true } }))
      .expect(201);
    expect(created.body).toMatchObject({ triggerEventType: 'MAINTAINER_ABANDONMENT', requireFullFunding: true, status: 'DRAFT' });
    expect(created.body.summary).toMatch(/fully funded/);
    ids.c = created.body.id;

    // Editing one condition keeps the others (no silent reset to defaults).
    const edited = await api(app, up).patch(`/commitments/${ids.c}`, { conditions: { deadlineDays: 21 } }).expect(200);
    expect(edited.body).toMatchObject({ deadlineDays: 21, requireFullFunding: true, requiredApprovals: 1 });
    await api(app, up).post(`/commitments/${ids.c}/activate`).expect(200);

    const overview = await api(app, up).get('/overview').expect(200);
    expect(overview.body.commitments.byStatus).toEqual({ ACTIVE: 1 });
    expect(overview.body.commitments.byFundingStatus).toEqual({ UNFUNDED: 1 });
    expect(overview.body.escrow).toEqual([
      {
        tokenSymbol: 'USDC',
        commitments: 1,
        committed: '250',
        confirmedFunded: '0',
        // Nothing has moved on-chain: no confirmed releases, refunds or held funds.
        released: '0',
        refunded: '0',
        locked: '0',
        pending: '0',
      },
    ]);
  });

  it('does not trigger a full-funding commitment until funding is confirmed', async () => {
    const event = await api(app, up)
      .post('/events', {
        projectId: ids.lib,
        type: 'MAINTAINER_ABANDONMENT',
        severity: 'HIGH',
        title: 'lib is no longer maintained',
        process: true,
      })
      .expect(201);
    expect(event.body.status).toBe('PROCESSED');
    let c = await api(app, up).get(`/commitments/${ids.c}`).expect(200);
    expect(c.body.status).toBe('ACTIVE');

    // Confirm full funding through the internal chain hook (no HTTP route exists).
    const escrow = app.get(EscrowService);
    const deposit = await api(app, up)
      .post('/escrow/deposits', {
        commitmentId: ids.c,
        amount: '250',
        txHash: `0x${'b'.repeat(64)}`,
        fromAddress: up.address,
      })
      .expect(201);
    await escrow.confirmRecord(deposit.body.id, { blockNumber: 1n });
    c = await api(app, up).get(`/commitments/${ids.c}`).expect(200);
    expect(c.body.fundingStatus).toBe('FUNDED');

    await api(app, up)
      .post('/events', {
        projectId: ids.lib,
        type: 'MAINTAINER_ABANDONMENT',
        severity: 'HIGH',
        title: 'lib archived on GitHub',
        externalId: 'archived-2',
        process: true,
      })
      .expect(201);
    c = await api(app, up).get(`/commitments/${ids.c}`).expect(200);
    expect(c.body.status).toBe('TRIGGERED');
  });

  it('counts abandonment as an incident in batch risk, matching the single assessment', async () => {
    const single = await api(app, other).get(`/projects/${ids.svc}/risk`).expect(200);
    const batch = await api(app, other).get(`/risk/projects?ids=${ids.svc},${ids.lib}`).expect(200);
    const svc = batch.body.items.find((i: { projectId: string }) => i.projectId === ids.svc);
    expect(svc).toMatchObject({ score: single.body.score, level: single.body.level });
    expect(single.body.context.incidents.length).toBeGreaterThan(0);
    await api(app, other).get('/risk/projects?ids=not-a-uuid').expect(400);
  });

  it('filters commitments to the caller’s projects', async () => {
    expect((await api(app, down).get('/commitments?mine=true').expect(200)).body.total).toBe(1);
    expect((await api(app, other).get('/commitments?mine=true').expect(200)).body.total).toBe(0);
    expect((await api(app, other).get('/commitments?fundingStatus=FUNDED').expect(200)).body.total).toBe(1);
  });

  it('lists reviewable migrations and reports reviewer eligibility', async () => {
    github.pulls.set('fs-test/svc#5', {
      title: 'Replace lib',
      state: 'open',
      merged: false,
      mergedAt: null,
      headSha: 'c'.repeat(40),
      author: 'down-dev',
      htmlUrl: 'https://github.com/fs-test/svc/pull/5',
      baseRef: 'main',
      additions: 10,
      deletions: 4,
      changedFiles: 2,
      reviews: { approved: 0, changesRequested: 0, commented: 0 },
    });
    const pr = await api(app, down)
      .post(`/commitments/${ids.c}/migrations`, { prUrl: 'https://github.com/fs-test/svc/pull/5' })
      .expect(201);

    for (const [user, expected] of [
      [up, 1],
      [rev, 1],
      [down, 0],
      [other, 0],
    ] as const) {
      const list = await api(app, user).get('/migrations?reviewable=true').expect(200);
      expect(list.body.total).toBe(expected);
    }
    const mine = await api(app, down).get('/migrations?mine=true').expect(200);
    expect(mine.body.items[0].commitment).toMatchObject({ id: ids.c, requiredApprovals: 1 });

    const ok = await api(app, rev).get(`/migrations/${pr.body.id}/approvals/eligibility`).expect(200);
    expect(ok.body).toEqual({ canReview: true, asProjectId: ids.lib, reason: null, requiresReleaseSignature: false });
    const no = await api(app, down).get(`/migrations/${pr.body.id}/approvals/eligibility`).expect(200);
    expect(no.body.canReview).toBe(false);
    expect(no.body.reason).toMatch(/your own submission|downstream/);
    const outsider = await api(app, other).get(`/migrations/${pr.body.id}/approvals/eligibility`).expect(200);
    expect(outsider.body.canReview).toBe(false);
  });
});
