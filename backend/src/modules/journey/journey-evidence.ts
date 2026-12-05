import type { Event } from '../../generated/prisma/client.js';
import type { ConditionCheck } from '../commitments/commitment-rules.js';

/** The real GitHub API. Any other host that "verified" an event is a stand-in. */
export const OFFICIAL_GITHUB_API_HOST = 'api.github.com';

/**
 * Who confirmed an event's facts. Separate from `provenance` (kept for
 * compatibility) so a local GitHub stand-in is never presented as GitHub.
 */
export type VerificationAuthority =
  | 'GITHUB_API'
  | 'LOCAL_GITHUB_STANDIN'
  | 'GITHUB_UNKNOWN_HOST'
  | 'ONCHAIN_SETTLEMENT'
  | 'NONE';

type EventFacts = Pick<Event, 'source' | 'verificationStatus' | 'verifiedVia'>;

export function verificationAuthority(e: EventFacts): VerificationAuthority {
  if (e.verificationStatus !== 'VERIFIED') return 'NONE';
  if (e.source === 'CHAIN_REACTION') return 'ONCHAIN_SETTLEMENT';
  if (e.source !== 'GITHUB') return 'NONE';
  if (!e.verifiedVia) return 'GITHUB_UNKNOWN_HOST';
  return e.verifiedVia === OFFICIAL_GITHUB_API_HOST
    ? 'GITHUB_API'
    : 'LOCAL_GITHUB_STANDIN';
}

/** A plain statement of where the event came from and what confirmed it. */
export function provenanceLabel(e: EventFacts): string {
  const authority = verificationAuthority(e);
  switch (e.source) {
    case 'SIMULATED':
      return 'Simulated event (demonstration, never verified)';
    case 'MANUAL':
      return 'Manually entered event (not verified)';
    case 'CHAIN_REACTION':
      return authority === 'ONCHAIN_SETTLEMENT'
        ? 'Chain reaction, confirmed by the parent payment settled on-chain'
        : 'Chain reaction, parent payment not yet confirmed on-chain';
    case 'GITHUB':
      if (authority === 'GITHUB_API')
        return 'Signed GitHub webhook, verified against api.github.com';
      if (authority === 'LOCAL_GITHUB_STANDIN')
        return `Signed webhook, verified against a local GitHub stand-in (${e.verifiedVia}), not GitHub`;
      if (authority === 'GITHUB_UNKNOWN_HOST')
        return 'Signed webhook, verified before the verifying host was recorded';
      return e.verificationStatus === 'FAILED'
        ? 'Signed webhook, GitHub did not confirm it'
        : 'Signed webhook, not yet verified';
    default:
      return 'Unknown source';
  }
}

/** WHEN = which upstream event; IF = the conditions that must also hold. */
const WHEN: ReadonlySet<ConditionCheck['condition']> = new Set([
  'upstream',
  'eventType',
]);

export interface ConditionResults {
  eligible: boolean;
  when: ConditionCheck[];
  if: ConditionCheck[];
  /** Severity threshold check, when the commitment has one. */
  severity: ConditionCheck | null;
  /** Installed version range vs the released version, when known. */
  versionCompatibility: ConditionCheck | null;
  fundingEligible: boolean | null;
}

interface StoredImpact {
  evaluatedCommitments?: {
    commitmentId: string;
    eligible: boolean;
    checks: ConditionCheck[];
  }[];
}

/** The stored evaluation of one commitment against one event, grouped as WHEN/IF. */
export function conditionResults(
  impact: unknown,
  commitmentId: string,
): ConditionResults | null {
  const list = (impact as StoredImpact | null)?.evaluatedCommitments;
  const found = Array.isArray(list)
    ? list.find((c) => c.commitmentId === commitmentId)
    : undefined;
  if (!found) return null;
  const by = (name: ConditionCheck['condition']) =>
    found.checks.find((c) => c.condition === name) ?? null;
  const funding = by('fullFunding');
  return {
    eligible: found.eligible,
    when: found.checks.filter((c) => WHEN.has(c.condition)),
    if: found.checks.filter((c) => !WHEN.has(c.condition)),
    severity: by('minSeverity'),
    versionCompatibility: by('versionImpact'),
    fundingEligible: funding ? funding.passed : null,
  };
}
