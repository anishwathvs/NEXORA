import semver from 'semver';
import { z } from 'zod';
import type { EventType, Severity } from '../../generated/prisma/client.js';
import { parseVersion } from '../dependencies/version-impact.js';

/**
 * Validation and classification of GitHub webhook payloads. Pure: the
 * service decides what to do with the result.
 */

const repositorySchema = z.object({
  id: z.number().int().positive(),
  full_name: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
});

export const envelopeSchema = z.object({
  action: z.string().max(50).optional(),
  repository: repositorySchema,
});

const releaseSchema = z.object({
  action: z.string().max(50),
  release: z.object({
    id: z.number().int().positive(),
    tag_name: z.string().min(1).max(64),
    name: z.string().max(500).nullable().optional(),
    body: z.string().nullable().optional(),
    html_url: z.url({ protocol: /^https$/ }),
    draft: z.boolean(),
    prerelease: z.boolean(),
    published_at: z.string().nullable().optional(),
  }),
  repository: repositorySchema,
});

const advisorySchema = z.object({
  action: z.string().max(50),
  repository_advisory: z.object({
    ghsa_id: z.string().regex(/^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/i),
    severity: z
      .enum(['low', 'medium', 'high', 'critical'])
      .nullable()
      .optional(),
    summary: z.string().min(1).max(1000),
    description: z.string().nullable().optional(),
    html_url: z.url({ protocol: /^https$/ }),
    published_at: z.string().nullable().optional(),
    vulnerabilities: z
      .array(
        z.object({
          package: z
            .object({
              ecosystem: z.string().nullable().optional(),
              name: z.string().nullable().optional(),
            })
            .nullable()
            .optional(),
          vulnerable_version_range: z.string().max(200).nullable().optional(),
          patched_versions: z.string().max(200).nullable().optional(),
        }),
      )
      .nullable()
      .optional(),
  }),
  repository: repositorySchema,
});

export type ReleasePayload = z.infer<typeof releaseSchema>['release'];
export type AdvisoryPayload = z.infer<
  typeof advisorySchema
>['repository_advisory'];

export type ParsedDelivery =
  | { kind: 'ping' }
  | { kind: 'ignore'; reason: string }
  | { kind: 'release'; release: ReleasePayload }
  | { kind: 'advisory'; advisory: AdvisoryPayload }
  | { kind: 'invalid'; reason: string };

function issues(error: z.ZodError): string {
  return error.issues
    .slice(0, 3)
    .map((i) => `${i.path.join('.')}: ${i.message}`)
    .join('; ');
}

/** Validates the payload of the events NEXORA acts on and ignores the rest. */
export function parseDelivery(
  eventName: string,
  payload: unknown,
): ParsedDelivery {
  if (eventName === 'ping') return { kind: 'ping' };
  if (eventName === 'release') {
    const parsed = releaseSchema.safeParse(payload);
    if (!parsed.success)
      return {
        kind: 'invalid',
        reason: `Malformed release payload (${issues(parsed.error)})`,
      };
    const { action, release } = parsed.data;
    // GitHub also sends "released"/"prereleased" for the same release; "published" is the one we act on.
    if (action !== 'published')
      return {
        kind: 'ignore',
        reason: `Release action "${action}" is not acted on (only "published")`,
      };
    if (release.draft)
      return { kind: 'ignore', reason: 'Draft releases are not events' };
    return { kind: 'release', release };
  }
  if (eventName === 'repository_advisory') {
    const parsed = advisorySchema.safeParse(payload);
    if (!parsed.success)
      return {
        kind: 'invalid',
        reason: `Malformed repository_advisory payload (${issues(parsed.error)})`,
      };
    if (parsed.data.action !== 'published')
      return {
        kind: 'ignore',
        reason: `Advisory action "${parsed.data.action}" is not acted on (only "published")`,
      };
    return { kind: 'advisory', advisory: parsed.data.repository_advisory };
  }
  return {
    kind: 'ignore',
    reason: `GitHub event "${eventName}" is not acted on`,
  };
}

export interface ReleaseClassification {
  type: Extract<EventType, 'RELEASE' | 'BREAKING_CHANGE'>;
  severity: Severity;
  reasons: string[];
}

/**
 * Release → event type and severity, by documented rules:
 * - BREAKING_CHANGE when the major version rises over the previous release,
 *   or the release notes announce a "BREAKING CHANGE"; otherwise RELEASE.
 * - Severity: LOW for a prerelease; CRITICAL when the name or notes say
 *   "critical"; HIGH for a breaking change; MEDIUM otherwise.
 */
export function classifyRelease(input: {
  tag: string;
  previousVersion: string | null;
  prerelease: boolean;
  name?: string | null;
  body?: string | null;
}): ReleaseClassification {
  const reasons: string[] = [];
  const next = parseVersion(input.tag);
  const previous = parseVersion(input.previousVersion);
  const text = `${input.name ?? ''}\n${input.body ?? ''}`;
  let breaking = false;
  if (next && previous) {
    breaking = semver.major(next) > semver.major(previous);
    reasons.push(
      breaking
        ? `major version ${semver.major(previous)} → ${semver.major(next)} (${previous} → ${next})`
        : `${previous} → ${next} keeps major version ${semver.major(next)}`,
    );
  } else if (!next) reasons.push(`tag ${input.tag} is not a semantic version`);
  else reasons.push('no earlier release to compare with');
  if (!breaking && /\bBREAKING[ -]CHANGES?\b/i.test(text)) {
    breaking = true;
    reasons.push('the release notes announce a BREAKING CHANGE');
  }
  let severity: Severity = breaking ? 'HIGH' : 'MEDIUM';
  if (input.prerelease) {
    severity = 'LOW';
    reasons.push('a prerelease');
  } else if (/\bcritical\b/i.test(text)) {
    severity = 'CRITICAL';
    reasons.push('the release name or notes call it critical');
  }
  return { type: breaking ? 'BREAKING_CHANGE' : 'RELEASE', severity, reasons };
}

/** Highest earlier stable version among `candidates`, below `tag`. */
export function previousStableVersion(
  tag: string,
  candidates: string[],
): string | null {
  const next = parseVersion(tag);
  if (!next) return null;
  const earlier = candidates
    .map((c) => parseVersion(c))
    .filter(
      (v): v is string =>
        v !== null && !semver.prerelease(v) && semver.lt(v, next),
    );
  return earlier.length ? semver.rsort(earlier)[0]! : null;
}

/**
 * The vulnerable range of the package this project publishes (or of the only
 * listed package), in node-semver syntax: GitHub writes ">= 1.0.0, < 1.9.1".
 */
export function advisoryAffectedRange(
  advisory: AdvisoryPayload,
  packageName: string | null,
): string | null {
  const vulns = (advisory.vulnerabilities ?? []).filter((v) =>
    v.vulnerable_version_range?.trim(),
  );
  const match =
    (packageName
      ? vulns.find(
          (v) => v.package?.name?.toLowerCase() === packageName.toLowerCase(),
        )
      : undefined) ?? (vulns.length === 1 ? vulns[0] : undefined);
  return (
    match?.vulnerable_version_range?.trim().replace(/\s*,\s*/g, ' ') ?? null
  );
}

export const ADVISORY_SEVERITY: Record<string, Severity> = {
  low: 'LOW',
  medium: 'MEDIUM',
  high: 'HIGH',
  critical: 'CRITICAL',
};
