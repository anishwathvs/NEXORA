import type {
  Journey,
  JourneyCommitment,
  JourneyEvent,
  JourneyExecution,
  ProjectRef,
} from "../../lib/api/journey";

/**
 * The guided demonstration's view of one recorded chain of consequences.
 * Pure: it only selects and summarises what the journey API returned. A step
 * is `recorded` only when the records prove it; nothing here invents data.
 */
export type StepState = "recorded" | "partial" | "not-reached";

export interface DemoModel {
  libraryA: ProjectRef | null;
  projectB: ProjectRef | null;
  projectC: ProjectRef | null;
  event: JourneyEvent | null;
  commitmentB: JourneyCommitment | null;
  reaction: JourneyEvent | null;
  commitmentC: JourneyCommitment | null;
  versionRangeB: string | null;
  versionRangeC: string | null;
  deposits: JourneyCommitment["escrowRecords"];
  migration: JourneyCommitment["migrations"][number] | null;
  approvals: number;
  payment: JourneyExecution | null;
  childTrigger: JourneyCommitment["transactions"][number] | null;
  states: Record<StepKey, StepState>;
}

export const STEP_KEYS = [
  "register",
  "commit",
  "escrow",
  "event",
  "migrate",
  "settle",
] as const;
export type StepKey = (typeof STEP_KEYS)[number];

/** Commitments reached from an event, through payments and their reactions. */
function containsCommitment(e: JourneyEvent, id: string): boolean {
  return e.commitments.some(
    (c) =>
      c.id === id ||
      c.executions.some((x) =>
        x.reactions.some((r) => containsCommitment(r, id)),
      ),
  );
}

function chooseB(journey: Journey): JourneyCommitment | null {
  if (!journey.root) return journey.commitments[0] ?? null;
  const all = journey.root.commitments;
  // The commitment whose branch leads to the one the demo was opened for.
  return (
    all.find((c) => c.id === journey.focusCommitmentId) ??
    all.find((c) =>
      c.executions.some((x) =>
        x.reactions.some((r) =>
          containsCommitment(r, journey.focusCommitmentId),
        ),
      ),
    ) ??
    all[0] ??
    null
  );
}

export function buildDemoModel(journey: Journey): DemoModel {
  const event = journey.root;
  const b = chooseB(journey);
  const confirmed =
    b?.executions.filter((x) => x.status === "CONFIRMED" && x.txHash) ?? [];
  const reactions = confirmed.flatMap((x) =>
    x.reactions.map((r) => ({ x, r })),
  );
  const reactionPick =
    reactions.find(({ r }) => r.commitments.length > 0) ?? reactions[0] ?? null;
  const reaction = reactionPick?.r ?? null;
  const c = reaction
    ? (reaction.commitments.find((x) => x.id === journey.focusCommitmentId) ??
      reaction.commitments[0] ??
      null)
    : null;
  const payment = reactionPick?.x ?? confirmed[0] ?? null;

  const deposits = (b?.escrowRecords ?? []).filter(
    (r) => r.type === "DEPOSIT" && r.status === "CONFIRMED",
  );
  const migration = b
    ? (b.migrations.find((m) => m.reviewStatus === "APPROVED") ??
      b.migrations[0] ??
      null)
    : null;
  const approvals = migration
    ? migration.approvals.filter((a) => a.decision === "APPROVE").length
    : 0;
  const childTrigger =
    c?.transactions.find(
      (t) => t.kind === "TRIGGER_BY_PARENT" && t.status === "CONFIRMED",
    ) ??
    c?.transactions.find(
      (t) => t.kind === "TRIGGER" && t.status === "CONFIRMED",
    ) ??
    null;

  const rangeOf = (e: JourneyEvent | null, projectId: string | undefined) =>
    (projectId &&
      e?.impact?.affectedProjects.find((p) => p.projectId === projectId)
        ?.versionRange) ||
    null;

  const deposited = Number(b?.funding.balances.deposited ?? 0);
  const states: Record<StepKey, StepState> = {
    register: b ? (c ? "recorded" : "partial") : "not-reached",
    commit:
      b && b.status !== "DRAFT" && b.status !== "CANCELLED"
        ? "recorded"
        : b
          ? "partial"
          : "not-reached",
    escrow:
      deposited > 0 && deposits.length > 0
        ? b && Number(b.funding.balances.deposited) >= Number(b.amount)
          ? "recorded"
          : "partial"
        : "not-reached",
    event: event
      ? event.provenance === "GITHUB_VERIFIED" ||
        event.provenance === "MANUAL" ||
        event.provenance === "SIMULATED"
        ? "recorded"
        : "partial"
      : "not-reached",
    migrate: migration
      ? b &&
        approvals >= b.requiredApprovals &&
        migration.reviewStatus === "APPROVED"
        ? "recorded"
        : "partial"
      : "not-reached",
    settle: payment
      ? c && c.status !== "ACTIVE" && childTrigger
        ? "recorded"
        : "partial"
      : "not-reached",
  };

  return {
    libraryA: event?.project ?? b?.upstream ?? null,
    projectB: b?.downstream ?? null,
    projectC: c?.downstream ?? null,
    event,
    commitmentB: b,
    reaction,
    commitmentC: c,
    versionRangeB: rangeOf(event, b?.downstream.id),
    versionRangeC: rangeOf(reaction, c?.downstream.id),
    deposits,
    migration,
    approvals,
    payment,
    childTrigger,
    states,
  };
}

/** The demo prefers a downstream (child) commitment: its journey shows all six steps. */
export function pickDefaultCommitment<
  T extends {
    id: string;
    onchainParentId: string | null;
    triggeredByEventId: string | null;
  },
>(items: T[]): T | null {
  return (
    items.find(
      (c) => c.onchainParentId !== null && c.triggeredByEventId !== null,
    ) ??
    items.find((c) => c.onchainParentId !== null) ??
    items.find((c) => c.triggeredByEventId !== null) ??
    null
  );
}
