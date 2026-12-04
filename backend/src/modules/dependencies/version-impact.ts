import semver from 'semver';
import type { EventType } from '../../generated/prisma/client.js';

/**
 * Version-aware dependency intelligence: does an upstream event affect a
 * downstream project, given the version range the downstream project declared
 * for the dependency? Pure functions; every verdict carries the reason shown
 * to users.
 *
 * Rules
 * - No declared range, or a range / version that is not semver: affected
 *   (we cannot rule it out), and the reason says so.
 * - Major release (BREAKING_CHANGE, or a RELEASE whose major version rises):
 *   affected when the range still admits versions of the old major line (the
 *   project is on the API that breaks). A range that only admits the new
 *   major is already migrated: unaffected. A range that admits the new
 *   version as well will install it automatically, which is noted.
 * - Minor or patch RELEASE: affected when the range admits the new version
 *   (it is picked up on the next install); otherwise the project is pinned
 *   away from it: unaffected. A RELEASE on a higher major line than the
 *   range admits is treated as breaking, even without a previous version.
 * - Prereleases follow npm semantics: `^1.4.0` never selects `2.0.0-beta.1`.
 * - SECURITY_ADVISORY with a vulnerable range: affected when the declared
 *   range overlaps it; with no vulnerable range, affected.
 * - DEPRECATION, MAINTAINER_ABANDONMENT and MIGRATION_COMPLETED do not depend
 *   on a version: affected.
 */
export type VersionVerdict = 'AFFECTED' | 'UNAFFECTED' | 'UNKNOWN';

export interface VersionImpact {
  verdict: VersionVerdict;
  /** AFFECTED and UNKNOWN both count as affected. */
  affected: boolean;
  reason: string;
}

export interface VersionEventInput {
  type: EventType;
  version?: string | null;
  previousVersion?: string | null;
  /** Vulnerable version range of a security advisory, e.g. "<1.9.1". */
  affectedRange?: string | null;
}

const OPTIONS = { loose: true } as const;

/** "v2.0.0" → "2.0.0"; "2" → "2.0.0"; keeps prerelease tags; null if not a version. */
export function parseVersion(v: string | null | undefined): string | null {
  const t = v?.trim().replace(/^[v=]+/i, '');
  if (!t) return null;
  return (
    semver.valid(t, OPTIONS) ??
    semver.valid(semver.coerce(t, OPTIONS)?.version ?? '', OPTIONS)
  );
}

function range(r: string | null | undefined): string | null {
  if (!r?.trim()) return null;
  return semver.validRange(r.trim(), OPTIONS);
}

const affected = (reason: string): VersionImpact => ({
  verdict: 'AFFECTED',
  affected: true,
  reason,
});
const unaffected = (reason: string): VersionImpact => ({
  verdict: 'UNAFFECTED',
  affected: false,
  reason,
});
const unknown = (reason: string): VersionImpact => ({
  verdict: 'UNKNOWN',
  affected: true,
  reason,
});

/** True when the event moves to a higher major version (from `previousVersion`, or 0.x/1.x → n.0.0). */
export function isMajorRelease(event: VersionEventInput): boolean {
  const next = parseVersion(event.version);
  if (!next) return false;
  const prev = parseVersion(event.previousVersion);
  if (prev) return semver.major(next) > semver.major(prev);
  return false;
}

export function assessVersionImpact(
  declaredRange: string | null | undefined,
  event: VersionEventInput,
): VersionImpact {
  switch (event.type) {
    case 'DEPRECATION':
    case 'MAINTAINER_ABANDONMENT':
    case 'MIGRATION_COMPLETED':
      return affected(
        'This event does not depend on a version: every dependent is affected',
      );
    default:
      break;
  }

  const declared = declaredRange?.trim() || null;
  if (!declared)
    return unknown(
      'No version range declared for this dependency; assumed affected',
    );
  const r = range(declared);
  if (!r)
    return unknown(
      `Range "${declared}" is not a semantic version range; assumed affected`,
    );

  if (event.type === 'SECURITY_ADVISORY') {
    const vulnerable = range(event.affectedRange);
    if (!event.affectedRange?.trim())
      return unknown(
        'The advisory names no vulnerable range; assumed affected',
      );
    if (!vulnerable)
      return unknown(
        `Vulnerable range "${event.affectedRange}" is not semver; assumed affected`,
      );
    return semver.intersects(r, vulnerable, OPTIONS)
      ? affected(
          `Range ${declared} overlaps the vulnerable versions ${event.affectedRange}`,
        )
      : unaffected(
          `Range ${declared} excludes the vulnerable versions ${event.affectedRange}`,
        );
  }

  // RELEASE / BREAKING_CHANGE
  const next = parseVersion(event.version);
  if (!event.version?.trim())
    return unknown('The event names no version; assumed affected');
  if (!next)
    return unknown(
      `Version "${event.version}" is not semver; assumed affected`,
    );
  const admitsNext = semver.satisfies(next, r, OPTIONS);
  const pre = semver.prerelease(next) ? ' (a prerelease)' : '';

  const major = event.type === 'BREAKING_CHANGE' || isMajorRelease(event);
  if (major) {
    const newMajor = semver.major(next);
    // Does the range admit any version below the new major line?
    const oldLine =
      newMajor > 0 ? semver.intersects(r, `<${newMajor}.0.0-0`, OPTIONS) : true;
    if (oldLine && admitsNext)
      return affected(
        `Range ${declared} admits ${next}${pre}: the next install picks up the breaking release`,
      );
    if (oldLine)
      return affected(
        `Range ${declared} is on the ${newMajor > 0 ? `pre-${newMajor}.x` : 'old'} line that ${next} breaks; a migration is needed`,
      );
    return unaffected(
      `Range ${declared} already targets ${newMajor}.x; it is not on the line that ${next} breaks`,
    );
  }

  // A new major line above everything the range admits is a breaking
  // change for this project even when the previous release is unknown.
  if (!admitsNext && semver.gtr(next, r, OPTIONS)) {
    const lowest = semver.minVersion(r, OPTIONS);
    if (lowest && semver.major(next) > semver.major(lowest))
      return affected(
        `${next} starts major line ${semver.major(next)}, beyond range ${declared}; a migration is needed to adopt it`,
      );
  }
  return admitsNext
    ? affected(
        `Range ${declared} admits ${next}${pre}: the next install picks it up`,
      )
    : unaffected(
        `Range ${declared} does not admit ${next}${pre}; the project stays on its pinned versions`,
      );
}
