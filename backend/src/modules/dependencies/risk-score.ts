import type { EventType, Severity } from '../../generated/prisma/client.js';

/**
 * Dependency Risk Radar — explainable scoring.
 *
 * The score (0–100) is a weighted sum of five factors, each normalised to
 * [0, 1]. Every factor reports its raw inputs and a plain-language
 * explanation so the number can be audited. Pure function: callers load the
 * inputs from the database.
 */
export const SEVERITY_WEIGHT: Record<Severity, number> = {
  LOW: 0.25,
  MEDIUM: 0.5,
  HIGH: 0.75,
  CRITICAL: 1,
};

export const RISK_WEIGHTS = {
  activeIncidents: 35,
  commitmentCoverage: 25,
  escrowFunding: 20,
  deadlinePressure: 10,
  dependencyExposure: 10,
} as const;

export type RiskFactorKey = keyof typeof RISK_WEIGHTS;
export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface RiskIncident {
  eventId: string;
  upstreamProjectId: string;
  type: EventType;
  severity: Severity;
  /** Hops between the incident's project and the assessed project. */
  depth: number;
  /** True when this project's migration for the incident is approved or executed. */
  resolved: boolean;
}

export interface RiskInputs {
  incidents: RiskIncident[];
  directDependencies: {
    dependencyId: string;
    upstreamProjectId: string;
    covered: boolean;
  }[];
  openCommitments: {
    commitmentId: string;
    amount: string;
    fundedAmount: string;
    tokenSymbol: string;
  }[];
  pendingMigrations: {
    commitmentId: string;
    deadlineAt: Date | null;
    submitted: boolean;
  }[];
  transitiveUpstreamCount: number;
  now: Date;
}

export interface RiskFactor {
  key: RiskFactorKey;
  weight: number;
  /** Normalised factor value in [0, 1]. */
  value: number;
  /** weight × value, rounded to 2 decimals. */
  contribution: number;
  explanation: string;
  evidence: Record<string, unknown>;
}

export interface RiskAssessment {
  score: number;
  level: RiskLevel;
  factors: RiskFactor[];
}

const DEADLINE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const clamp = (n: number) => Math.min(1, Math.max(0, n));
const round2 = (n: number) => Math.round(n * 100) / 100;

function factor(
  key: RiskFactorKey,
  value: number,
  explanation: string,
  evidence: Record<string, unknown>,
): RiskFactor {
  const v = round2(clamp(value));
  return {
    key,
    weight: RISK_WEIGHTS[key],
    value: v,
    contribution: round2(RISK_WEIGHTS[key] * v),
    explanation,
    evidence,
  };
}

export function riskLevel(score: number): RiskLevel {
  if (score >= 75) return 'CRITICAL';
  if (score >= 50) return 'HIGH';
  if (score >= 25) return 'MEDIUM';
  return 'LOW';
}

export function computeRiskScore(input: RiskInputs): RiskAssessment {
  const factors: RiskFactor[] = [];

  // 1. Unresolved upstream incidents, weighted by severity and attenuated by distance.
  const unresolved = input.incidents.filter((i) => !i.resolved);
  const incidentLoad = unresolved.reduce(
    (sum, i) => sum + SEVERITY_WEIGHT[i.severity] / Math.max(1, i.depth),
    0,
  );
  factors.push(
    factor(
      'activeIncidents',
      incidentLoad,
      unresolved.length === 0
        ? 'No unresolved breaking changes, advisories or deprecations upstream in the risk window.'
        : `${unresolved.length} unresolved upstream incident(s); severity-weighted load ${round2(incidentLoad)} (1.0 saturates).`,
      {
        unresolvedEventIds: unresolved.map((i) => i.eventId),
        resolvedEventIds: input.incidents
          .filter((i) => i.resolved)
          .map((i) => i.eventId),
      },
    ),
  );

  // 2. Direct dependencies with no open commitment protecting this project.
  const deps = input.directDependencies;
  const uncovered = deps.filter((d) => !d.covered);
  factors.push(
    factor(
      'commitmentCoverage',
      deps.length === 0 ? 0 : uncovered.length / deps.length,
      deps.length === 0
        ? 'The project declares no upstream dependencies.'
        : `${uncovered.length} of ${deps.length} direct upstream dependencies have no open commitment.`,
      { uncoveredDependencyIds: uncovered.map((d) => d.dependencyId) },
    ),
  );

  // 3. Escrow funding shortfall across open commitments (average funding ratio).
  const open = input.openCommitments;
  const ratios = open.map((c) => {
    const amount = Number(c.amount);
    return amount > 0 ? clamp(Number(c.fundedAmount) / amount) : 1;
  });
  const avgFunded =
    ratios.length === 0 ? 1 : ratios.reduce((a, b) => a + b, 0) / ratios.length;
  factors.push(
    factor(
      'escrowFunding',
      open.length === 0 ? 0 : 1 - avgFunded,
      open.length === 0
        ? 'No open commitments target this project, so there is no escrow to fund.'
        : `Open commitments are on average ${Math.round(avgFunded * 100)}% funded by confirmed escrow.`,
      {
        commitments: open.map((c, i) => ({
          commitmentId: c.commitmentId,
          amount: c.amount,
          fundedAmount: c.fundedAmount,
          tokenSymbol: c.tokenSymbol,
          fundedRatio: round2(ratios[i]),
        })),
      },
    ),
  );

  // 4. Triggered migrations close to (or past) their deadline without a submission.
  const pending = input.pendingMigrations;
  const pressured = pending.filter(
    (m) =>
      !m.submitted &&
      m.deadlineAt !== null &&
      m.deadlineAt.getTime() - input.now.getTime() <= DEADLINE_WINDOW_MS,
  );
  factors.push(
    factor(
      'deadlinePressure',
      pending.length === 0 ? 0 : pressured.length / pending.length,
      pending.length === 0
        ? 'No triggered migrations are pending.'
        : `${pressured.length} of ${pending.length} pending migration(s) are due within 7 days without a submitted PR.`,
      { atRiskCommitmentIds: pressured.map((m) => m.commitmentId) },
    ),
  );

  // 5. Size of the transitive upstream surface.
  factors.push(
    factor(
      'dependencyExposure',
      input.transitiveUpstreamCount / 10,
      `Depends on ${input.transitiveUpstreamCount} project(s) directly or transitively (10 saturates).`,
      { transitiveUpstreamCount: input.transitiveUpstreamCount },
    ),
  );

  const score = Math.round(factors.reduce((sum, f) => sum + f.contribution, 0));
  return { score, level: riskLevel(score), factors };
}
