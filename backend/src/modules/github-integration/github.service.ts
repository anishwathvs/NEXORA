import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../config/env.validation.js';

export interface PullRequestMetadata {
  title: string;
  state: string;
  merged: boolean;
  mergedAt: string | null;
  headSha: string | null;
  author: string | null;
  htmlUrl: string;
  baseRef: string | null;
  additions: number | null;
  deletions: number | null;
  changedFiles: number | null;
  reviews: {
    approved: number;
    changesRequested: number;
    commented: number;
  } | null;
}

export type FetchResult<T> =
  | { ok: true; data: T }
  /** `status` is the HTTP status when GitHub answered; absent on network errors. */
  | { ok: false; error: string; status?: number };

export interface ReleaseMetadata {
  tagName: string;
  draft: boolean;
  prerelease: boolean;
  publishedAt: string | null;
  htmlUrl: string;
}

export interface AdvisoryMetadata {
  ghsaId: string;
  state: string;
  severity: string | null;
  publishedAt: string | null;
  htmlUrl: string;
}

export interface RepositoryMetadata {
  fullName: string;
  archived: boolean;
  htmlUrl: string;
}

interface GithubPullResponse {
  title: string;
  state: string;
  merged?: boolean;
  merged_at: string | null;
  html_url: string;
  head?: { sha?: string };
  base?: { ref?: string };
  user?: { login?: string } | null;
  additions?: number;
  deletions?: number;
  changed_files?: number;
}

interface GithubReviewResponse {
  state: string;
  user?: { login?: string } | null;
}

/**
 * Read-only client for the GitHub REST API. Failures never throw: callers get
 * `{ ok: false, error }` and store the evidence as "metadata unavailable".
 * Set GITHUB_TOKEN to raise rate limits and read private repositories.
 */
@Injectable()
export class GithubService {
  private readonly logger = new Logger(GithubService.name);
  private readonly baseUrl: string;
  private readonly token?: string;
  private readonly timeoutMs: number;

  constructor(config: ConfigService<EnvironmentVariables, true>) {
    this.baseUrl = config.get('GITHUB_API_URL', { infer: true });
    this.token = config.get('GITHUB_TOKEN', { infer: true });
    this.timeoutMs = config.get('GITHUB_TIMEOUT_MS', { infer: true });
  }

  async fetchPullRequest(
    owner: string,
    repo: string,
    number: number,
  ): Promise<FetchResult<PullRequestMetadata>> {
    const path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${number}`;
    const pull = await this.get<GithubPullResponse>(path);
    if (!pull.ok) return pull;

    const reviews = await this.get<GithubReviewResponse[]>(
      `${path}/reviews?per_page=100`,
    );
    let reviewSummary: PullRequestMetadata['reviews'] = null;
    if (reviews.ok) {
      // Only the latest review per reviewer counts, as on GitHub.
      const latest = new Map<string, string>();
      for (const review of reviews.data)
        latest.set(review.user?.login ?? 'unknown', review.state);
      const states = [...latest.values()];
      reviewSummary = {
        approved: states.filter((s) => s === 'APPROVED').length,
        changesRequested: states.filter((s) => s === 'CHANGES_REQUESTED')
          .length,
        commented: states.filter((s) => s === 'COMMENTED').length,
      };
    }

    const p = pull.data;
    return {
      ok: true,
      data: {
        title: p.title,
        state: p.state,
        merged: Boolean(p.merged ?? p.merged_at),
        mergedAt: p.merged_at,
        headSha: p.head?.sha ?? null,
        author: p.user?.login ?? null,
        htmlUrl: p.html_url,
        baseRef: p.base?.ref ?? null,
        additions: p.additions ?? null,
        deletions: p.deletions ?? null,
        changedFiles: p.changed_files ?? null,
        reviews: reviewSummary,
      },
    };
  }

  /** A published release by tag (drafts are only visible with a token). */
  async fetchRelease(
    owner: string,
    repo: string,
    tag: string,
  ): Promise<FetchResult<ReleaseMetadata>> {
    const result = await this.get<{
      tag_name: string;
      draft: boolean;
      prerelease: boolean;
      published_at: string | null;
      html_url: string;
    }>(
      `${this.repoPath(owner, repo)}/releases/tags/${encodeURIComponent(tag)}`,
    );
    if (!result.ok) return result;
    const r = result.data;
    return {
      ok: true,
      data: {
        tagName: r.tag_name,
        draft: Boolean(r.draft),
        prerelease: Boolean(r.prerelease),
        publishedAt: r.published_at,
        htmlUrl: r.html_url,
      },
    };
  }

  /** The repository's most recent releases (newest first, up to 30). */
  async listReleases(
    owner: string,
    repo: string,
  ): Promise<FetchResult<ReleaseMetadata[]>> {
    const result = await this.get<
      {
        tag_name: string;
        draft: boolean;
        prerelease: boolean;
        published_at: string | null;
        html_url: string;
      }[]
    >(`${this.repoPath(owner, repo)}/releases?per_page=30`);
    if (!result.ok) return result;
    if (!Array.isArray(result.data))
      return { ok: false, error: 'GitHub returned an unexpected release list' };
    return {
      ok: true,
      data: result.data.map((r) => ({
        tagName: r.tag_name,
        draft: Boolean(r.draft),
        prerelease: Boolean(r.prerelease),
        publishedAt: r.published_at,
        htmlUrl: r.html_url,
      })),
    };
  }

  /** A repository security advisory (GHSA) published by the repository. */
  async fetchAdvisory(
    owner: string,
    repo: string,
    ghsaId: string,
  ): Promise<FetchResult<AdvisoryMetadata>> {
    const result = await this.get<{
      ghsa_id: string;
      state: string;
      severity: string | null;
      published_at: string | null;
      html_url: string;
    }>(
      `${this.repoPath(owner, repo)}/security-advisories/${encodeURIComponent(ghsaId)}`,
    );
    if (!result.ok) return result;
    const a = result.data;
    return {
      ok: true,
      data: {
        ghsaId: a.ghsa_id,
        state: a.state,
        severity: a.severity,
        publishedAt: a.published_at,
        htmlUrl: a.html_url,
      },
    };
  }

  async fetchRepository(
    owner: string,
    repo: string,
  ): Promise<FetchResult<RepositoryMetadata>> {
    const result = await this.get<{
      full_name: string;
      archived: boolean;
      html_url: string;
    }>(this.repoPath(owner, repo));
    if (!result.ok) return result;
    return {
      ok: true,
      data: {
        fullName: result.data.full_name,
        archived: Boolean(result.data.archived),
        htmlUrl: result.data.html_url,
      },
    };
  }

  private repoPath(owner: string, repo: string) {
    return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  }

  private async get<T>(path: string): Promise<FetchResult<T>> {
    try {
      const response = await fetch(`${this.baseUrl}${path}`, {
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'nexora-backend',
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok) {
        return {
          ok: false,
          error: `GitHub API responded ${response.status} for ${path}`,
          status: response.status,
        };
      }
      return { ok: true, data: (await response.json()) as T };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`GitHub request failed for ${path}: ${message}`);
      return { ok: false, error: `GitHub request failed: ${message}` };
    }
  }
}
