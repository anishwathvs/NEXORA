/**
 * Parsing of GitHub repository and pull-request URLs. Pure functions, no I/O.
 */
export interface GithubRepositoryRef {
  owner: string;
  repo: string;
  /** Lower-cased "owner/repo", used as the registry identity. */
  fullName: string;
  /** Canonical https URL. */
  url: string;
}

export interface GithubPullRequestRef extends GithubRepositoryRef {
  number: number;
  prUrl: string;
}

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;

function parseGithubPath(input: string): string[] | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (!['github.com', 'www.github.com'].includes(url.hostname.toLowerCase()))
    return null;
  if (url.search || url.hash || url.username || url.password || url.port)
    return null;
  return url.pathname.split('/').filter(Boolean);
}

function toRepoRef(owner: string, rawRepo: string): GithubRepositoryRef | null {
  const repo = rawRepo.replace(/\.git$/i, '');
  if (!OWNER.test(owner) || !REPO.test(repo) || repo === '.' || repo === '..')
    return null;
  return {
    owner,
    repo,
    fullName: `${owner}/${repo}`.toLowerCase(),
    url: `https://github.com/${owner}/${repo}`,
  };
}

/** Accepts https://github.com/<owner>/<repo>[.git][/]. */
export function parseRepositoryUrl(input: string): GithubRepositoryRef | null {
  const parts = parseGithubPath(input);
  if (!parts || parts.length !== 2) return null;
  return toRepoRef(parts[0], parts[1]);
}

/** Accepts https://github.com/<owner>/<repo>/pull/<number>[/]. */
export function parsePullRequestUrl(
  input: string,
): GithubPullRequestRef | null {
  const parts = parseGithubPath(input);
  if (
    !parts ||
    parts.length !== 4 ||
    parts[2] !== 'pull' ||
    !/^[1-9]\d{0,9}$/.test(parts[3])
  )
    return null;
  const repo = toRepoRef(parts[0], parts[1]);
  if (!repo) return null;
  const number = Number(parts[3]);
  return { ...repo, number, prUrl: `${repo.url}/pull/${number}` };
}

export type GithubEvidenceRef =
  | (GithubRepositoryRef & { kind: 'repository' })
  | (GithubRepositoryRef & { kind: 'release'; tag: string })
  | (GithubRepositoryRef & { kind: 'advisory'; ghsaId: string });

const GHSA = /^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/i;

/**
 * Evidence URLs for upstream events:
 *   https://github.com/<owner>/<repo>                         (repository state)
 *   https://github.com/<owner>/<repo>/releases/tag/<tag>      (release)
 *   https://github.com/<owner>/<repo>/security/advisories/<GHSA-id>
 */
export function parseEvidenceUrl(input: string): GithubEvidenceRef | null {
  const parts = parseGithubPath(input);
  if (!parts || parts.length < 2) return null;
  const repo = toRepoRef(parts[0], parts[1]);
  if (!repo) return null;
  if (parts.length === 2) return { ...repo, kind: 'repository' };
  if (parts.length >= 5 && parts[2] === 'releases' && parts[3] === 'tag') {
    const tag = decodeURIComponent(parts.slice(4).join('/'));
    return tag && tag.length <= 200 ? { ...repo, kind: 'release', tag } : null;
  }
  if (
    parts.length === 5 &&
    parts[2] === 'security' &&
    parts[3] === 'advisories' &&
    GHSA.test(parts[4])
  )
    return { ...repo, kind: 'advisory', ghsaId: `GHSA${parts[4].slice(4).toLowerCase()}` };
  return null;
}
