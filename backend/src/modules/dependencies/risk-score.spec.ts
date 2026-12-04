import { computeRiskScore, riskLevel, type RiskInputs } from './risk-score.js';

const now = new Date('2026-12-01T00:00:00Z');
const base: RiskInputs = {
  incidents: [],
  directDependencies: [],
  openCommitments: [],
  pendingMigrations: [],
  transitiveUpstreamCount: 0,
  now,
};

describe('computeRiskScore', () => {
  it('scores an isolated project as zero risk', () => {
    const result = computeRiskScore(base);
    expect(result.score).toBe(0);
    expect(result.level).toBe('LOW');
    expect(result.factors).toHaveLength(5);
  });

  it('weights incidents by severity and distance and ignores resolved ones', () => {
    const result = computeRiskScore({
      ...base,
      incidents: [
        {
          eventId: 'e1',
          upstreamProjectId: 'u',
          type: 'BREAKING_CHANGE',
          severity: 'HIGH',
          depth: 1,
          resolved: false,
        },
        {
          eventId: 'e2',
          upstreamProjectId: 'v',
          type: 'SECURITY_ADVISORY',
          severity: 'CRITICAL',
          depth: 4,
          resolved: false,
        },
        {
          eventId: 'e3',
          upstreamProjectId: 'u',
          type: 'DEPRECATION',
          severity: 'CRITICAL',
          depth: 1,
          resolved: true,
        },
      ],
    });
    const incidents = result.factors.find((f) => f.key === 'activeIncidents')!;
    expect(incidents.value).toBe(1); // 0.75 + 1/4 = 1.0
    expect(incidents.contribution).toBe(35);
    expect(incidents.evidence).toEqual({
      unresolvedEventIds: ['e1', 'e2'],
      resolvedEventIds: ['e3'],
    });
  });

  it('accounts for coverage, funding, deadlines and exposure', () => {
    const result = computeRiskScore({
      ...base,
      directDependencies: [
        { dependencyId: 'd1', upstreamProjectId: 'u', covered: true },
        { dependencyId: 'd2', upstreamProjectId: 'v', covered: false },
      ],
      openCommitments: [
        {
          commitmentId: 'c1',
          amount: '100',
          fundedAmount: '100',
          tokenSymbol: 'USDC',
        },
        {
          commitmentId: 'c2',
          amount: '100',
          fundedAmount: '0',
          tokenSymbol: 'USDC',
        },
      ],
      pendingMigrations: [
        {
          commitmentId: 'c1',
          deadlineAt: new Date(now.getTime() + 2 * 86400000),
          submitted: false,
        },
        {
          commitmentId: 'c2',
          deadlineAt: new Date(now.getTime() + 20 * 86400000),
          submitted: false,
        },
      ],
      transitiveUpstreamCount: 5,
    });
    const byKey = Object.fromEntries(
      result.factors.map((f) => [f.key, f.value]),
    );
    expect(byKey).toEqual({
      activeIncidents: 0,
      commitmentCoverage: 0.5,
      escrowFunding: 0.5,
      deadlinePressure: 0.5,
      dependencyExposure: 0.5,
    });
    expect(result.score).toBe(
      Math.round(25 * 0.5 + 20 * 0.5 + 10 * 0.5 + 10 * 0.5),
    );
  });

  it('maps scores to levels', () => {
    expect([0, 24, 25, 50, 75, 100].map(riskLevel)).toEqual([
      'LOW',
      'LOW',
      'MEDIUM',
      'HIGH',
      'CRITICAL',
      'CRITICAL',
    ]);
  });
});
