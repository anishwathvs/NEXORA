import { describe, expect, it } from 'vitest';
import {
  conditionResults,
  provenanceLabel,
  verificationAuthority,
} from './journey-evidence.js';

const ev = (
  source: string,
  verificationStatus: string,
  verifiedVia: string | null = null,
) =>
  ({ source, verificationStatus, verifiedVia }) as Parameters<
    typeof verificationAuthority
  >[0];

describe('verificationAuthority', () => {
  it('only api.github.com counts as GitHub', () => {
    expect(
      verificationAuthority(ev('GITHUB', 'VERIFIED', 'api.github.com')),
    ).toBe('GITHUB_API');
    expect(
      verificationAuthority(ev('GITHUB', 'VERIFIED', '127.0.0.1:4010')),
    ).toBe('LOCAL_GITHUB_STANDIN');
    expect(verificationAuthority(ev('GITHUB', 'VERIFIED', null))).toBe(
      'GITHUB_UNKNOWN_HOST',
    );
  });
  it('unverified, simulated and manual events have no authority', () => {
    expect(verificationAuthority(ev('GITHUB', 'UNVERIFIED'))).toBe('NONE');
    expect(verificationAuthority(ev('SIMULATED', 'UNVERIFIED'))).toBe('NONE');
    expect(verificationAuthority(ev('MANUAL', 'UNVERIFIED'))).toBe('NONE');
  });
  it('a verified chain reaction is confirmed by on-chain settlement', () => {
    expect(
      verificationAuthority(ev('CHAIN_REACTION', 'VERIFIED', 'chain:31337')),
    ).toBe('ONCHAIN_SETTLEMENT');
  });
});

describe('provenanceLabel', () => {
  it('never calls a stand-in GitHub', () => {
    const label = provenanceLabel(ev('GITHUB', 'VERIFIED', '127.0.0.1:4010'));
    expect(label).toContain('local GitHub stand-in');
    expect(label).toContain('not GitHub');
    expect(
      provenanceLabel(ev('GITHUB', 'VERIFIED', 'api.github.com')),
    ).toContain('api.github.com');
    expect(provenanceLabel(ev('SIMULATED', 'UNVERIFIED'))).toMatch(
      /^Simulated/,
    );
  });
});

describe('conditionResults', () => {
  const impact = {
    evaluatedCommitments: [
      {
        commitmentId: 'c1',
        eligible: true,
        checks: [
          { condition: 'status', passed: true, detail: 'ACTIVE' },
          { condition: 'upstream', passed: true, detail: 'A' },
          { condition: 'eventType', passed: true, detail: 'BREAKING_CHANGE' },
          { condition: 'minSeverity', passed: true, detail: 'CRITICAL ≥ HIGH' },
          {
            condition: 'versionImpact',
            passed: true,
            detail: '^1.4.0 excludes 2.0.0',
          },
          { condition: 'fullFunding', passed: false, detail: '500/1000' },
        ],
      },
    ],
  };
  it('groups WHEN and IF and picks out severity, version and funding', () => {
    const r = conditionResults(impact, 'c1')!;
    expect(r.when.map((c) => c.condition)).toEqual(['upstream', 'eventType']);
    expect(r.if.map((c) => c.condition)).toEqual([
      'status',
      'minSeverity',
      'versionImpact',
      'fullFunding',
    ]);
    expect(r.severity?.passed).toBe(true);
    expect(r.versionCompatibility?.detail).toContain('2.0.0');
    expect(r.fundingEligible).toBe(false);
  });
  it('returns null when the commitment was not evaluated or impact is missing', () => {
    expect(conditionResults(impact, 'other')).toBeNull();
    expect(conditionResults(null, 'c1')).toBeNull();
  });
});
