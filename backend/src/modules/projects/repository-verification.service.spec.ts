import type { ConfigService } from '@nestjs/config';
import type {
  FetchResult,
  GithubService,
  RepositoryMetadata,
} from '../github-integration/github.service.js';
import { RepositoryVerificationService } from './repository-verification.service.js';

function service(
  result: FetchResult<RepositoryMetadata>,
  { required = false, authenticated = false } = {},
) {
  const github = {
    fetchRepository: vi.fn(async () => result),
    authenticated,
  } as unknown as GithubService;
  const config = { get: () => required } as unknown as ConfigService<
    never,
    true
  >;
  return new RepositoryVerificationService(
    null as never,
    github,
    null as never,
    null as never,
    config,
  );
}

const found = (
  over: Partial<RepositoryMetadata> = {},
): FetchResult<RepositoryMetadata> => ({
  ok: true,
  data: {
    id: 1,
    fullName: 'acme/core',
    archived: false,
    htmlUrl: 'h',
    private: false,
    defaultBranch: 'main',
    ...over,
  },
});

describe('RepositoryVerificationService.check', () => {
  it('distinguishes found, not found and unavailable', async () => {
    expect(await service(found()).check('acme', 'core')).toMatchObject({
      status: 'FOUND',
      githubRepoId: 1n,
      defaultBranch: 'main',
    });
    expect(
      await service({ ok: false, error: '404', status: 404 }).check(
        'acme',
        'core',
      ),
    ).toMatchObject({
      status: 'NOT_FOUND',
      detail: expect.stringContaining('without a server token'),
    });
    expect(
      await service(
        { ok: false, error: '404', status: 404 },
        { authenticated: true },
      ).check('acme', 'core'),
    ).toMatchObject({
      status: 'NOT_FOUND',
      detail: expect.stringContaining('server token cannot read it'),
    });
    expect(
      await service({
        ok: false,
        error: 'rate limit',
        status: 403,
        rateLimited: true,
      }).check('acme', 'core'),
    ).toMatchObject({
      status: 'UNAVAILABLE',
    });
    expect(
      await service({ ok: false, error: 'fetch failed' }).check('acme', 'core'),
    ).toMatchObject({ status: 'UNAVAILABLE' });
    // Without an id GitHub's answer is not usable as identity.
    expect(
      await service(found({ id: undefined })).check('acme', 'core'),
    ).toMatchObject({ status: 'UNAVAILABLE' });
  });
});

describe('RepositoryVerificationService.checkForRegistration', () => {
  it('rejects a renamed repository', async () => {
    await expect(
      service(found({ fullName: 'acme/new' })).checkForRegistration(
        'acme',
        'core',
      ),
    ).rejects.toThrow('acme/core is now acme/new');
  });
  it('allows a missing repository by default, refuses it with GITHUB_REQUIRE_REPOSITORY', async () => {
    const missing = { ok: false as const, error: '404', status: 404 };
    expect(
      await service(missing).checkForRegistration('acme', 'core'),
    ).toMatchObject({ status: 'NOT_FOUND' });
    await expect(
      service(missing, { required: true }).checkForRegistration('acme', 'core'),
    ).rejects.toThrow('was not found on GitHub');
    await expect(
      service(
        { ok: false, error: 'fetch failed' },
        { required: true },
      ).checkForRegistration('acme', 'core'),
    ).rejects.toThrow('Could not check the repository');
    expect(
      await service(found(), { required: true }).checkForRegistration(
        'acme',
        'core',
      ),
    ).toMatchObject({ status: 'FOUND' });
  });
});
