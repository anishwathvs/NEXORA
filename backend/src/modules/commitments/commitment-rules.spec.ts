import {
  assertTransition,
  canTransition,
  COMMITMENT_TRANSITIONS,
  evaluateCommitment,
  isMajorVersionBump,
  parseMajorVersion,
  validateCommitmentTerms,
  type MatchableCommitment,
} from './commitment-rules.js';

const commitment: MatchableCommitment = {
  status: 'ACTIVE',
  upstreamProjectId: 'core',
  triggerEventType: 'BREAKING_CHANGE',
  minSeverity: 'HIGH',
  requireMajorVersionBump: true,
};
const event = {
  projectId: 'core',
  type: 'BREAKING_CHANGE' as const,
  severity: 'HIGH' as const,
  version: '2.0.0',
  previousVersion: '1.9.3',
};

describe('commitment state machine', () => {
  it('allows the happy path and recovery edges', () => {
    const path = [
      'DRAFT',
      'ACTIVE',
      'TRIGGERED',
      'MIGRATION_SUBMITTED',
      'APPROVED',
      'EXECUTING',
      'EXECUTED',
    ] as const;
    for (let i = 0; i < path.length - 1; i++)
      expect(canTransition(path[i], path[i + 1])).toBe(true);
    expect(canTransition('MIGRATION_SUBMITTED', 'TRIGGERED')).toBe(true);
    expect(canTransition('EXECUTING', 'APPROVED')).toBe(true);
  });

  it('rejects skipping steps and leaving terminal states', () => {
    expect(canTransition('DRAFT', 'TRIGGERED')).toBe(false);
    expect(canTransition('ACTIVE', 'APPROVED')).toBe(false);
    expect(canTransition('TRIGGERED', 'CANCELLED')).toBe(false);
    for (const terminal of ['EXECUTED', 'EXPIRED', 'CANCELLED'] as const) {
      expect(COMMITMENT_TRANSITIONS[terminal]).toEqual([]);
    }
    expect(() => assertTransition('EXECUTED', 'ACTIVE')).toThrow(
      /EXECUTED → ACTIVE/,
    );
  });
});

describe('evaluateCommitment', () => {
  it('is eligible when every WHEN/IF clause holds', () => {
    const result = evaluateCommitment(commitment, event);
    expect(result.eligible).toBe(true);
    expect(result.checks.map((c) => c.condition)).toEqual([
      'status',
      'upstream',
      'eventType',
      'minSeverity',
      'majorVersionBump',
    ]);
  });

  it('explains each failing condition', () => {
    const failing = (overrides: object) =>
      evaluateCommitment(commitment, { ...event, ...overrides })
        .checks.filter((c) => !c.passed)
        .map((c) => c.condition);
    expect(failing({ severity: 'MEDIUM' })).toEqual(['minSeverity']);
    expect(failing({ version: '1.10.0' })).toEqual(['majorVersionBump']);
    expect(failing({ version: undefined })).toEqual(['majorVersionBump']);
    expect(failing({ type: 'DEPRECATION' })).toEqual(['eventType']);
    expect(failing({ projectId: 'other' })).toEqual(['upstream']);
    expect(
      evaluateCommitment({ ...commitment, status: 'TRIGGERED' }, event)
        .eligible,
    ).toBe(false);
    expect(
      evaluateCommitment({ ...commitment, status: 'DRAFT' }, event, {
        assumeStatus: 'ACTIVE',
      }).eligible,
    ).toBe(true);
  });

  it('passes severity at or above the minimum', () => {
    expect(
      evaluateCommitment(commitment, { ...event, severity: 'CRITICAL' })
        .eligible,
    ).toBe(true);
  });
});

describe('full-funding condition', () => {
  it('requires confirmed full funding only when the commitment asks for it', () => {
    const strict = { ...commitment, requireFullFunding: true };
    for (const fundingStatus of ['UNFUNDED', 'PARTIALLY_FUNDED'] as const) {
      const r = evaluateCommitment({ ...strict, fundingStatus }, event);
      expect(r.eligible).toBe(false);
      expect(r.checks.at(-1)).toMatchObject({
        condition: 'fullFunding',
        passed: false,
      });
    }
    expect(
      evaluateCommitment({ ...strict, fundingStatus: 'FUNDED' }, event)
        .eligible,
    ).toBe(true);
    expect(
      evaluateCommitment({ ...commitment, fundingStatus: 'UNFUNDED' }, event)
        .eligible,
    ).toBe(true);
  });
});

describe('version parsing', () => {
  it('parses common version formats', () => {
    expect(parseMajorVersion('v3.1.0')).toBe(3);
    expect(parseMajorVersion('=12.0.0-beta.1')).toBe(12);
    expect(parseMajorVersion('7')).toBe(7);
    expect(parseMajorVersion('latest')).toBeNull();
    expect(isMajorVersionBump('1.9.9', '2.0.0')).toBe(true);
    expect(isMajorVersionBump('2.0.0', '2.1.0')).toBe(false);
    expect(isMajorVersionBump(null, '2.0.0')).toBeNull();
  });
});

describe('validateCommitmentTerms', () => {
  const terms = {
    sponsorProjectId: 'core',
    upstreamProjectId: 'core',
    downstreamProjectId: 'app',
    triggerEventType: 'BREAKING_CHANGE' as const,
    requireMajorVersionBump: true,
    requiredApprovals: 2,
    deadlineDays: 30,
  };

  it('accepts valid terms', () => {
    expect(validateCommitmentTerms(terms)).toEqual([]);
  });

  it('lets a downstream project fund its own migration (reviewers stay independent)', () => {
    expect(
      validateCommitmentTerms({ ...terms, sponsorProjectId: 'app' }),
    ).toEqual([]);
  });

  it('reports each invalid rule', () => {
    expect(
      validateCommitmentTerms({ ...terms, downstreamProjectId: 'core' }),
    ).toEqual([
      'upstreamProjectId and downstreamProjectId must be different projects',
    ]);
    expect(
      validateCommitmentTerms({
        ...terms,
        triggerEventType: 'SECURITY_ADVISORY',
      })[0],
    ).toMatch(/requireMajorVersionBump/);
    expect(
      validateCommitmentTerms({ ...terms, requiredApprovals: 0 })[0],
    ).toMatch(/requiredApprovals/);
    expect(validateCommitmentTerms({ ...terms, deadlineDays: 400 })[0]).toMatch(
      /deadlineDays/,
    );
  });
});
