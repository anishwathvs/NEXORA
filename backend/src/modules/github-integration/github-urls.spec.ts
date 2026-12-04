import { parseEvidenceUrl, parsePullRequestUrl, parseRepositoryUrl } from './github-urls.js';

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

describe('parseEvidenceUrl', () => {
  it('parses release, advisory and repository evidence', () => {
    expect(parseEvidenceUrl('https://github.com/Acme/Lib/releases/tag/v2.0.0')).toMatchObject({
      kind: 'release',
      fullName: 'acme/lib',
      tag: 'v2.0.0',
    });
    expect(
      parseEvidenceUrl('https://github.com/acme/lib/security/advisories/GHSA-2xr9-cxqx-mmw6'),
    ).toMatchObject({ kind: 'advisory', ghsaId: 'GHSA-2xr9-cxqx-mmw6' });
    expect(parseEvidenceUrl('https://github.com/acme/lib')).toMatchObject({ kind: 'repository' });
  });

  it('rejects other hosts and malformed evidence', () => {
    expect(parseEvidenceUrl('https://gitlab.com/acme/lib/releases/tag/v1')).toBeNull();
    expect(parseEvidenceUrl('http://github.com/acme/lib')).toBeNull();
    expect(parseEvidenceUrl('https://github.com/acme/lib/security/advisories/CVE-2026-1')).toBeNull();
    expect(parseEvidenceUrl('https://github.com/acme/lib/issues/1')).toBeNull();
  });
});
