import { applyHttpSecurity } from '../src/common/http/security.js';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Wallet } from 'ethers';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import {
  GithubService,
  type AdvisoryMetadata,
  type FetchResult,
  type PullRequestMetadata,
  type ReleaseMetadata,
  type RepositoryMetadata,
} from '../src/modules/github-integration/github.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

export const hasTestDatabase = Boolean(process.env.TEST_DATABASE_URL);

/**
 * Test double for the GitHub API (no network in tests). Returns metadata for
 * PR numbers it knows about and "unavailable" otherwise, like the real client.
 */
export class FakeGithubService {
  /** A stand-in, not api.github.com: events it verifies are labelled as such. */
  readonly apiHost = 'github-standin.test';
  readonly pulls = new Map<string, PullRequestMetadata>();
  /** Keyed "owner/repo@tag", "owner/repo#GHSA-…" and "owner/repo". */
  readonly releases = new Map<string, ReleaseMetadata>();
  readonly advisories = new Map<string, AdvisoryMetadata>();
  readonly repositories = new Map<string, RepositoryMetadata>();
  /** Keyed "owner/repo@ref:path". */
  readonly files = new Map<string, string>();
  /** Set to make every call fail like a network error or a rate limit. */
  failure: { error: string; status?: number; rateLimited?: boolean } | null = null;
  authenticated = false;
  calls = 0;

  private found<T>(data: T | undefined): FetchResult<T> {
    this.calls += 1;
    if (this.failure) return { ok: false, ...this.failure };
    return data
      ? { ok: true, data }
      : { ok: false, error: 'GitHub API responded 404', status: 404 };
  }

  async fetchRelease(owner: string, repo: string, tag: string) {
    return this.found(this.releases.get(`${owner}/${repo}@${tag}`.toLowerCase()));
  }

  async listReleases(owner: string, repo: string): Promise<FetchResult<ReleaseMetadata[]>> {
    this.calls += 1;
    const prefix = `${owner}/${repo}@`.toLowerCase();
    return {
      ok: true,
      data: [...this.releases].filter(([k]) => k.startsWith(prefix)).map(([, v]) => v),
    };
  }

  async fetchAdvisory(owner: string, repo: string, ghsaId: string) {
    return this.found(this.advisories.get(`${owner}/${repo}#${ghsaId}`.toLowerCase()));
  }

  async fetchRepository(owner: string, repo: string) {
    return this.found(this.repositories.get(`${owner}/${repo}`.toLowerCase()));
  }

  async fetchFile(owner: string, repo: string, path: string, ref: string) {
    return this.found(this.files.get(`${owner}/${repo}@${ref}:${path}`.toLowerCase()));
  }

  async fetchPullRequest(
    owner: string,
    repo: string,
    number: number,
  ): Promise<FetchResult<PullRequestMetadata>> {
    this.calls += 1;
    const data = this.pulls.get(`${owner}/${repo}#${number}`.toLowerCase());
    return data
      ? { ok: true, data }
      : { ok: false, error: 'GitHub API responded 404' };
  }
}

export const ADMIN_PRIVATE_KEY = `0x${'a1'.repeat(32)}`;

/** Boots the full AppModule against TEST_DATABASE_URL (env set in vitest.config.e2e.ts). */
export async function createTestApp() {
  const github = new FakeGithubService();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(GithubService)
    .useValue(github)
    .compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>({ rawBody: true });
  app.setGlobalPrefix('api');
  applyHttpSecurity(app, { CORS_ORIGINS: ['http://localhost:5173'], TRUST_PROXY: false });
  await app.init();
  return { app, github, prisma: app.get(PrismaService) };
}

export async function resetDatabase(prisma: PrismaService): Promise<void> {
  const tables = await prisma.client.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  if (tables.length === 0) return;
  const list = tables.map((t) => `"public"."${t.tablename}"`).join(', ');
  await prisma.client.$executeRawUnsafe(
    `TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`,
  );
}

export interface TestUser {
  wallet: Wallet;
  address: string;
  token: string;
  id: string;
}

/** Signs in through the real wallet-signature flow. */
export async function signIn(
  app: INestApplication<App>,
  wallet: Wallet = Wallet.createRandom() as unknown as Wallet,
): Promise<TestUser> {
  const address = wallet.address.toLowerCase();
  const nonce = await request(app.getHttpServer())
    .post('/api/auth/nonce')
    .send({ walletAddress: address })
    .expect(200);
  const signature = await wallet.signMessage(nonce.body.message);
  const verified = await request(app.getHttpServer())
    .post('/api/auth/verify')
    .send({ walletAddress: address, nonce: nonce.body.nonce, signature })
    .expect(200);
  return {
    wallet,
    address,
    token: verified.body.accessToken,
    id: verified.body.user.id,
  };
}

export function api(app: INestApplication<App>, user?: TestUser) {
  const server = app.getHttpServer();
  const auth = (r: request.Test) =>
    user ? r.set('Authorization', `Bearer ${user.token}`) : r;
  return {
    get: (url: string) => auth(request(server).get(`/api${url}`)),
    post: (url: string, body?: object) =>
      auth(request(server).post(`/api${url}`)).send(body ?? {}),
    patch: (url: string, body?: object) =>
      auth(request(server).patch(`/api${url}`)).send(body ?? {}),
    delete: (url: string) => auth(request(server).delete(`/api${url}`)),
  };
}
