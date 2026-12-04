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
});
