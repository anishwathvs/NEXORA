import { parsePullRequestUrl, parseRepositoryUrl } from './github-urls.js';

describe('parseRepositoryUrl', () => {
  it('normalises valid repository URLs', () => {
    for (const url of [
      'https://github.com/Foo/bar',
      'https://github.com/Foo/bar.git',
      'https://www.github.com/Foo/bar/',
    ]) {
      expect(parseRepositoryUrl(url)).toEqual({
        owner: 'Foo',
        repo: 'bar',
        fullName: 'foo/bar',
        url: 'https://github.com/Foo/bar',
      });
    }
  });

  it('rejects anything that is not a GitHub repository URL', () => {
    for (const url of [
      'http://github.com/foo/bar',
      'https://gitlab.com/foo/bar',
      'https://github.com/foo',
      'https://github.com/foo/bar/tree/main',
      'https://github.com/foo/bar?tab=readme',
      'https://github.com/-foo/bar',
      'https://github.com/foo/..',
      'not a url',
    ]) {
      expect(parseRepositoryUrl(url)).toBeNull();
    }
  });
});

describe('parsePullRequestUrl', () => {
  it('parses pull request URLs', () => {
    expect(
      parsePullRequestUrl('https://github.com/Foo/bar/pull/42/'),
    ).toMatchObject({
      fullName: 'foo/bar',
      number: 42,
      prUrl: 'https://github.com/Foo/bar/pull/42',
    });
  });

  it('rejects issues, files views and invalid numbers', () => {
    for (const url of [
      'https://github.com/foo/bar/issues/42',
      'https://github.com/foo/bar/pull/42/files',
      'https://github.com/foo/bar/pull/0',
      'https://github.com/foo/bar/pull/abc',
    ]) {
      expect(parsePullRequestUrl(url)).toBeNull();
    }
  });
});
