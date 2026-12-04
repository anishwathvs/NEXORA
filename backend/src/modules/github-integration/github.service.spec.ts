import type { ConfigService } from '@nestjs/config';
import { GithubService } from './github.service.js';

function service() {
  const values: Record<string, unknown> = {
    GITHUB_API_URL: 'https://api.github.test',
    GITHUB_TOKEN: 'tkn',
    GITHUB_TIMEOUT_MS: 1000,
  };
  return new GithubService({
    get: (key: string) => values[key],
  } as unknown as ConfigService<never, true>);
}

describe('GithubService', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('maps pull request and review data', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const body = url.endsWith('/reviews?per_page=100')
        ? [
            { state: 'COMMENTED', user: { login: 'a' } },
            { state: 'APPROVED', user: { login: 'a' } },
            { state: 'CHANGES_REQUESTED', user: { login: 'b' } },
          ]
        : {
            title: 'Migrate',
            state: 'closed',
            merged: true,
            merged_at: '2026-01-01T00:00:00Z',
            html_url: 'https://github.com/o/r/pull/1',
            head: { sha: 'abc' },
            base: { ref: 'main' },
            user: { login: 'dev' },
            additions: 1,
            deletions: 2,
            changed_files: 3,
          };
      return new Response(JSON.stringify(body), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await service().fetchPullRequest('o', 'r', 1);
    expect(result).toEqual({
      ok: true,
      data: expect.objectContaining({
        title: 'Migrate',
        merged: true,
        headSha: 'abc',
        author: 'dev',
        reviews: { approved: 1, changesRequested: 1, commented: 0 },
      }),
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe('https://api.github.test/repos/o/r/pulls/1');
    expect((init.headers as Record<string, string>).Authorization).toBe(
      'Bearer tkn',
    );
  });

  it('returns an error result instead of throwing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 404 })),
    );
    expect(await service().fetchPullRequest('o', 'r', 9)).toEqual({
      ok: false,
      error: expect.stringMatching(/404/),
      status: 404,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down');
      }),
    );
    expect(await service().fetchPullRequest('o', 'r', 9)).toEqual({
      ok: false,
      error: expect.stringMatching(/network down/),
    });
  });

  it('reads releases, advisories and repositories for event verification', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/releases/tags/v2.0.0'))
        return Response.json({ tag_name: 'v2.0.0', draft: false, prerelease: false, published_at: '2026-01-01T00:00:00Z', html_url: 'h' });
      if (url.endsWith('/security-advisories/GHSA-abcd-efgh-ijkl'))
        return Response.json({ ghsa_id: 'GHSA-abcd-efgh-ijkl', state: 'published', severity: 'high', published_at: null, html_url: 'h' });
      if (url.endsWith('/repos/o/r')) return Response.json({ full_name: 'o/r', archived: true, html_url: 'h' });
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    expect(await service().fetchRelease('o', 'r', 'v2.0.0')).toEqual({
      ok: true,
      data: { tagName: 'v2.0.0', draft: false, prerelease: false, publishedAt: '2026-01-01T00:00:00Z', htmlUrl: 'h' },
    });
    expect(await service().fetchAdvisory('o', 'r', 'GHSA-abcd-efgh-ijkl')).toMatchObject({
      ok: true,
      data: { state: 'published', severity: 'high' },
    });
    expect(await service().fetchRepository('o', 'r')).toMatchObject({ ok: true, data: { archived: true } });
    expect(await service().fetchRelease('o', 'r', 'missing')).toMatchObject({ ok: false, status: 404 });
  });
});
