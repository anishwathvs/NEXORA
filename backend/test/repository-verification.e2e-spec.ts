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
 * GitHub repository verification: "exists", "accessible" and "controlled"
 * are separate facts, each recorded only on evidence.
 */
const MASTER = 'e2e-webhook-master-0123456789abcdef0123456789';

describe.skipIf(!hasTestDatabase)('Repository verification (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let github: FakeGithubService;
  let alice: TestUser, bob: TestUser;
  let delivery = 0;

  const repo = (
    name: string,
    over: Partial<{ id: number; private: boolean; archived: boolean }> = {},
  ) =>
    github.repositories.set(`acme/${name}`, {
      id: over.id ?? 9000 + name.length,
      fullName: `acme/${name}`,
      archived: over.archived ?? false,
      private: over.private ?? false,
      htmlUrl: `https://github.com/acme/${name}`,
      defaultBranch: 'main',
    });

  const register = (user: TestUser, name: string) =>
    api(app, user).post('/projects', {
      repositoryUrl: `https://github.com/acme/${name}`,
      payoutAddress: user.address,
    });

  const ping = (
    projectId: string,
    repository: { id: number; full_name: string },
  ) => {
    const raw = JSON.stringify({
      zen: 'Practicality beats purity.',
      repository,
    });
    return request(app.getHttpServer())
      .post('/api/webhooks/github')
      .set('Content-Type', 'application/json')
      .set('X-GitHub-Event', 'ping')
      .set('X-GitHub-Delivery', `repo-delivery-${++delivery}`)
      .set(
        'X-Hub-Signature-256',
        signWebhookBody(projectWebhookSecret(MASTER, projectId), raw),
      )
      .send(raw);
  };

  beforeAll(async () => {
    ({ app, prisma, github } = await createTestApp());
    await resetDatabase(prisma);
    [alice, bob] = await Promise.all([signIn(app), signIn(app)]);
  });

  afterEach(() => {
    github.failure = null;
  });

  afterAll(async () => {
    await app?.close();
  });

  it('records a public repository GitHub confirms, without claiming control', async () => {
    repo('core', { id: 501 });
    const r = await register(alice, 'core').expect(201);
    expect(r.body).toMatchObject({
      repositoryStatus: 'FOUND',
      githubRepoId: '501',
      repositoryPrivate: false,
      repositoryArchived: false,
      defaultBranch: 'main',
      ownershipStatus: 'UNVERIFIED',
      ownershipMethod: null,
    });
    expect(r.body.repositoryDetail).toBe(
      'Exists on GitHub; public; default branch main',
    );
    const status = await api(app, alice)
      .get(`/projects/${r.body.id}/repository`)
      .expect(200);
    expect(status.body).toMatchObject({
      repository: { status: 'FOUND', githubRepoId: '501', private: false },
      ownership: { status: 'UNVERIFIED', method: null },
      instructions: {
        file: '.nexora-verify',
        line: `nexora-project=${r.body.id}`,
        branch: 'main',
      },
    });
    // The status (with instructions) is for maintainers.
    await api(app, bob).get(`/projects/${r.body.id}/repository`).expect(403);
  });

  it('records private and archived repositories the server token can read', async () => {
    repo('secret', { id: 502, private: true, archived: true });
    const r = await register(alice, 'secret').expect(201);
    expect(r.body).toMatchObject({
      repositoryStatus: 'FOUND',
      repositoryPrivate: true,
      repositoryArchived: true,
    });
    expect(r.body.repositoryDetail).toContain(
      'private (readable with the server token); archived',
    );
  });

  it('registers a repository GitHub cannot find as NOT_FOUND, and network failures as UNAVAILABLE', async () => {
    const missing = await register(alice, 'ghost').expect(201);
    expect(missing.body).toMatchObject({
      repositoryStatus: 'NOT_FOUND',
      githubRepoId: null,
    });
    expect(missing.body.repositoryDetail).toContain(
      'no such public repository',
    );

    github.failure = {
      error: 'GitHub API rate limit reached until 2026-12-05T10:00:00.000Z',
      status: 403,
      rateLimited: true,
    };
    const limited = await register(alice, 'later').expect(201);
    expect(limited.body).toMatchObject({ repositoryStatus: 'UNAVAILABLE' });
    expect(limited.body.repositoryDetail).toContain('rate limit');

    github.failure = { error: 'GitHub API request failed: fetch failed' };
    const offline = await register(alice, 'offline').expect(201);
    expect(offline.body.repositoryStatus).toBe('UNAVAILABLE');
  });

  it('re-checks a repository once GitHub can answer', async () => {
    const project = await prisma.client.project.findUniqueOrThrow({
      where: { githubFullName: 'acme/later' },
    });
    repo('later', { id: 503 });
    await api(app, bob)
      .post(`/projects/${project.id}/repository/check`)
      .expect(403);
    const r = await api(app, alice)
      .post(`/projects/${project.id}/repository/check`)
      .expect(200);
    expect(r.body.repository).toMatchObject({
      status: 'FOUND',
      githubRepoId: '503',
      defaultBranch: 'main',
    });
    const audit = await prisma.client.auditLog.findMany({
      where: { entityId: project.id, action: 'project.repository_checked' },
    });
    expect(audit).toHaveLength(1);
  });

  it('refuses a repository that was renamed or recreated', async () => {
    // GitHub answers for acme/old with the new name: register the canonical URL.
    github.repositories.set('acme/old', {
      id: 504,
      fullName: 'acme/renamed',
      archived: false,
      private: false,
      htmlUrl: 'https://github.com/acme/renamed',
      defaultBranch: 'main',
    });
    const renamed = await register(alice, 'old').expect(409);
    expect(renamed.body.message).toContain('acme/old is now acme/renamed');
    expect(
      await prisma.client.project.count({
        where: { githubFullName: 'acme/old' },
      }),
    ).toBe(0);

    // The same name, now a different repository id: re-check refuses to adopt it.
    const core = await prisma.client.project.findUniqueOrThrow({
      where: { githubFullName: 'acme/core' },
    });
    repo('core', { id: 777 });
    const recreated = await api(app, alice)
      .post(`/projects/${core.id}/repository/check`)
      .expect(409);
    expect(recreated.body.message).toContain('deleted and recreated');
    expect(
      (
        await prisma.client.project.findUniqueOrThrow({
          where: { id: core.id },
        })
      ).githubRepoId,
    ).toBe(501n);
    repo('core', { id: 501 });
  });

  it('verifies control from a committed .nexora-verify file, and only from the right content', async () => {
    const core = await prisma.client.project.findUniqueOrThrow({
      where: { githubFullName: 'acme/core' },
    });
    const verify = () =>
      api(app, alice).post(`/projects/${core.id}/ownership/verify`);

    const absent = await verify().expect(400);
    expect(absent.body.message).toContain(
      `.nexora-verify was not found on main`,
    );
    expect(absent.body.message).toContain(`nexora-project=${core.id}`);

    github.files.set(
      'acme/core@main:.nexora-verify',
      'nexora-project=someone-elses-project\n',
    );
    const wrong = await verify().expect(400);
    expect(wrong.body.message).toContain('does not contain the line');

    github.failure = { error: 'GitHub API request failed: fetch failed' };
    await verify().expect(503);
    github.failure = null;

    // Bob is not a maintainer: a file he could see does not make him one.
    await api(app, bob)
      .post(`/projects/${core.id}/ownership/verify`)
      .expect(403);

    github.files.set(
      'acme/core@main:.nexora-verify',
      `# NEXORA\nnexora-project=${core.id}\n`,
    );
    const ok = await verify().expect(200);
    expect(ok.body.ownership).toMatchObject({
      status: 'VERIFIED',
      method: 'REPOSITORY_FILE',
    });
    expect(ok.body.ownership.detail).toContain('write access');
    const audit = await prisma.client.auditLog.findFirst({
      where: { entityId: core.id, action: 'project.ownership_verified' },
    });
    expect(audit?.metadata).toMatchObject({
      method: 'REPOSITORY_FILE',
      branch: 'main',
      githubRepoId: '501',
    });
  });

  it('cannot verify control of a repository GitHub cannot find', async () => {
    const ghost = await prisma.client.project.findUniqueOrThrow({
      where: { githubFullName: 'acme/ghost' },
    });
    const r = await api(app, alice)
      .post(`/projects/${ghost.id}/ownership/verify`)
      .expect(400);
    expect(r.body.message).toContain('Cannot verify control');
  });

  it('a signed webhook delivery proves control and pins the repository id', async () => {
    const ghost = await prisma.client.project.findUniqueOrThrow({
      where: { githubFullName: 'acme/ghost' },
    });
    await ping(ghost.id, { id: 601, full_name: 'acme/ghost' }).expect(202);
    const after = await prisma.client.project.findUniqueOrThrow({
      where: { id: ghost.id },
    });
    expect(after).toMatchObject({
      githubRepoId: 601n,
      ownershipStatus: 'VERIFIED',
      ownershipMethod: 'SIGNED_WEBHOOK',
    });
    expect(after.ownershipDetail).toContain('admin access');

    // A delivery from another repository id with the same name is refused.
    const other = await ping(ghost.id, {
      id: 602,
      full_name: 'acme/ghost',
    }).expect(409);
    expect(other.body.message).toContain('registered as id 601');
  });

  it('an unsigned or mis-signed delivery proves nothing', async () => {
    const offline = await prisma.client.project.findUniqueOrThrow({
      where: { githubFullName: 'acme/offline' },
    });
    const core = await prisma.client.project.findUniqueOrThrow({
      where: { githubFullName: 'acme/core' },
    });
    // Signed with another project's secret.
    const raw = JSON.stringify({
      repository: { id: 603, full_name: 'acme/offline' },
    });
    await request(app.getHttpServer())
      .post('/api/webhooks/github')
      .set('Content-Type', 'application/json')
      .set('X-GitHub-Event', 'ping')
      .set('X-GitHub-Delivery', 'repo-delivery-forged')
      .set(
        'X-Hub-Signature-256',
        signWebhookBody(projectWebhookSecret(MASTER, core.id), raw),
      )
      .send(raw)
      .expect(401);
    const after = await prisma.client.project.findUniqueOrThrow({
      where: { id: offline.id },
    });
    expect(after).toMatchObject({
      ownershipStatus: 'UNVERIFIED',
      githubRepoId: null,
    });
  });
});
