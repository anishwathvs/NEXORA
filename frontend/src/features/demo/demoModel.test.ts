import { describe, expect, it } from "vitest";
import type {
  Journey,
  JourneyCommitment,
  JourneyEvent,
} from "../../lib/api/journey";
import { buildDemoModel, pickDefaultCommitment } from "./demoModel";

const ref = (id: string) => ({
  id,
  name: id.toUpperCase(),
  githubFullName: `demo/${id}`,
});

function commitment(
  id: string,
  over: Partial<JourneyCommitment> = {},
): JourneyCommitment {
  return {
    kind: "commitment",
    id,
    title: `Commitment ${id}`,
    status: "ACTIVE",
    triggerEventType: "BREAKING_CHANGE",
    sponsor: ref("b"),
    upstream: ref("a"),
    downstream: ref("b"),
    amount: "1000",
    tokenSymbol: "TUSD",
    requiredApprovals: 1,
    network: { chainId: 31337, name: "Local Hardhat" },
    onchain: {
      id: "1",
      status: "ACTIVE",
      approvers: [],
      registeredTxHash: null,
      parentId: null,
      parentMilestone: null,
      parentCommitment: null,
    },
    funding: {
      status: "UNFUNDED",
      balances: {
        deposited: "0",
        released: "0",
        refunded: "0",
        held: "0",
        invariantHolds: true,
      },
    },
    milestones: [],
    migrations: [],
    executions: [],
    transactions: [],
    escrowRecords: [],
    ...over,
  };
}

function event(
  id: string,
  commitments: JourneyCommitment[],
  over: Partial<JourneyEvent> = {},
): JourneyEvent {
  return {
    kind: "event",
    id,
    project: ref("a"),
    type: "BREAKING_CHANGE",
    severity: "CRITICAL",
    title: "A 2.0",
    version: "v2.0.0",
    previousVersion: "1.9.0",
    affectedRange: null,
    source: "GITHUB",
    sourceUrl: null,
    provenance: "GITHUB_VERIFIED",
    automated: true,
    registeredBy: null,
    verificationStatus: "VERIFIED",
    verificationDetail: null,
    status: "PROCESSED",
    occurredAt: null,
    createdAt: "2026-12-05T00:00:00Z",
    sourceExecution: null,
    impact: {
      affectedProjects: [
        {
          projectId: "b",
          name: "B",
          githubFullName: "demo/b",
          depth: 1,
          versionRange: "^1.4.0",
        },
      ],
      unaffectedProjects: [],
      evaluatedCommitments: [],
      triggeredCommitmentIds: [],
    },
    commitments,
    ...over,
  };
}

describe("buildDemoModel", () => {
  it("marks nothing as done that the records do not show", () => {
    const m = buildDemoModel({
      focusCommitmentId: "cb",
      root: null,
      commitments: [commitment("cb")],
    });
    expect(m.states).toEqual({
      register: "partial",
      commit: "recorded",
      escrow: "not-reached",
      event: "not-reached",
      migrate: "not-reached",
      settle: "not-reached",
    });
    expect(m.payment).toBeNull();
    expect(m.childTrigger).toBeNull();
  });

  it("follows a full A → B → C journey to the child opened in the demo", () => {
    const c = commitment("cc", {
      status: "TRIGGERED",
      upstream: ref("b"),
      downstream: ref("c"),
      transactions: [
        {
          id: "t",
          kind: "TRIGGER_BY_PARENT",
          status: "CONFIRMED",
          txHash: "0xchild",
          blockNumber: "9",
          milestoneIndex: null,
          error: null,
        },
      ],
    });
    const reaction = event("r", [c], {
      project: ref("b"),
      provenance: "CHAIN_REACTION",
      impact: {
        affectedProjects: [
          {
            projectId: "c",
            name: "C",
            githubFullName: "demo/c",
            depth: 1,
            versionRange: "^1.0.0",
          },
        ],
        unaffectedProjects: [],
        evaluatedCommitments: [],
        triggeredCommitmentIds: ["cc"],
      },
    });
    const b = commitment("cb", {
      status: "TRIGGERED",
      funding: {
        status: "FUNDED",
        balances: {
          deposited: "1000",
          released: "600",
          refunded: "0",
          held: "400",
          invariantHolds: true,
        },
      },
      escrowRecords: [
        {
          type: "DEPOSIT",
          status: "CONFIRMED",
          amount: "1000",
          txHash: "0xdep",
          milestoneIndex: null,
          fromAddress: null,
          toAddress: null,
          createdAt: "",
        },
      ],
      migrations: [
        {
          id: "m",
          prUrl: "https://github.com/demo/b/pull/1",
          milestoneIndex: 0,
          reviewStatus: "APPROVED",
          metadataStatus: "FETCHED",
          prState: "closed",
          merged: true,
          githubAuthor: "dev",
          headSha: null,
          submittedBy: { walletAddress: "0x1", displayName: null },
          approvals: [
            {
              decision: "APPROVE",
              approver: { walletAddress: "0x2", displayName: null },
              approverProject: ref("a"),
              createdAt: "",
              signed: true,
            },
          ],
        },
      ],
      executions: [
        {
          id: "x0",
          milestoneIndex: 0,
          status: "FAILED",
          amount: "600",
          tokenSymbol: "TUSD",
          recipientAddress: null,
          txHash: "0xfail",
          blockNumber: null,
          failureReason: "reverted",
          submittedAt: null,
          confirmedAt: null,
          reactions: [],
        },
        {
          id: "x1",
          milestoneIndex: 0,
          status: "CONFIRMED",
          amount: "600",
          tokenSymbol: "TUSD",
          recipientAddress: "0x3",
          txHash: "0xpaid",
          blockNumber: "8",
          failureReason: null,
          submittedAt: null,
          confirmedAt: "",
          reactions: [reaction],
        },
      ],
    });
    const other = commitment("other");
    const journey: Journey = {
      focusCommitmentId: "cc",
      root: event("e", [other, b]),
      commitments: [],
    };
    const m = buildDemoModel(journey);
    expect(m.commitmentB?.id).toBe("cb");
    expect(m.commitmentC?.id).toBe("cc");
    expect(m.payment?.txHash).toBe("0xpaid");
    expect(m.childTrigger?.txHash).toBe("0xchild");
    expect(m.versionRangeB).toBe("^1.4.0");
    expect(m.versionRangeC).toBe("^1.0.0");
    expect(Object.values(m.states).every((s) => s === "recorded")).toBe(true);
  });

  it("does not count an unverified GitHub event or a failed payment as done", () => {
    const b = commitment("cb", {
      executions: [
        {
          id: "x0",
          milestoneIndex: 0,
          status: "FAILED",
          amount: "600",
          tokenSymbol: "TUSD",
          recipientAddress: null,
          txHash: "0xfail",
          blockNumber: null,
          failureReason: "reverted",
          submittedAt: null,
          confirmedAt: null,
          reactions: [],
        },
      ],
    });
    const m = buildDemoModel({
      focusCommitmentId: "cb",
      root: event("e", [b], { provenance: "GITHUB_UNVERIFIED" }),
      commitments: [],
    });
    expect(m.states.event).toBe("partial");
    expect(m.states.settle).toBe("not-reached");
    expect(m.payment).toBeNull();
  });
});

describe("pickDefaultCommitment", () => {
  it("prefers a triggered child commitment", () => {
    const items = [
      { id: "1", onchainParentId: null, triggeredByEventId: "e" },
      { id: "2", onchainParentId: "7", triggeredByEventId: null },
      { id: "3", onchainParentId: "7", triggeredByEventId: "r" },
    ];
    expect(pickDefaultCommitment(items)?.id).toBe("3");
    expect(pickDefaultCommitment([])).toBeNull();
  });
});
