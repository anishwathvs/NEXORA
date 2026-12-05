import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stubApi, type Route } from "../../test/http";
import { DemoPage } from "./DemoPage";

vi.mock("../../lib/chain/context", () => ({
  useWallet: () => ({ chain: null }),
}));

const ref = (id: string) => ({
  id,
  name: `Project ${id}`,
  githubFullName: `demo/${id}`,
});

/** A commitment that exists but has not been funded or triggered. */
const journeyB = {
  focusCommitmentId: "cb",
  root: null,
  commitments: [
    {
      kind: "commitment",
      id: "cb",
      title: "Fund B migration",
      status: "ACTIVE",
      triggerEventType: "BREAKING_CHANGE",
      sponsor: ref("b"),
      upstream: ref("a"),
      downstream: ref("b"),
      amount: "1000",
      tokenSymbol: "TUSD",
      requiredApprovals: 1,
      network: null,
      onchain: {
        id: null,
        status: null,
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
      milestones: [
        {
          index: 0,
          title: "Migrate",
          amount: "1000",
          status: "PENDING",
          requiredApprovals: 1,
          deadlineAt: null,
        },
      ],
      migrations: [],
      executions: [],
      transactions: [],
      escrowRecords: [],
    },
  ],
};

function setup(routes: Route[], url = "/demo") {
  const api = stubApi(routes);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[url]}>
        <DemoPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return api;
}

const emptyList = {
  method: "GET",
  path: "/commitments",
  body: { items: [], total: 0, skip: 0, take: 100 },
};

describe("DemoPage", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("says so when no journey has been recorded, instead of showing sample data", async () => {
    setup([emptyList]);
    expect(
      await screen.findByRole("heading", {
        name: "No chain of consequences has been recorded yet",
      }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /Step 1/ })).toBeNull();
    expect(screen.getByText("Read-only walkthrough")).toBeInTheDocument();
  });

  it("shows an error when the journey cannot be loaded", async () => {
    setup(
      [
        emptyList,
        {
          method: "GET",
          path: "/commitments/missing/journey",
          status: 404,
          body: { message: "Commitment missing not found" },
        },
      ],
      "/demo?commitment=missing",
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("Not found");
  });

  it("marks steps the records do not prove as not reached and offers no financial actions", async () => {
    const { calls } = setup(
      [
        emptyList,
        { method: "GET", path: "/commitments/cb/journey", body: journeyB },
        {
          method: "GET",
          path: "/commitments/cb",
          status: 404,
          body: { message: "gone" },
        },
        {
          method: "GET",
          path: "/projects/a",
          status: 404,
          body: { message: "gone" },
        },
        {
          method: "GET",
          path: "/projects/b",
          status: 404,
          body: { message: "gone" },
        },
        {
          method: "GET",
          path: "/chain/config",
          status: 404,
          body: { message: "off" },
        },
      ],
      "/demo?commitment=cb",
    );
    const steps = await screen.findAllByRole("region", { name: /^Step \d —/ });
    expect(steps).toHaveLength(6);
    expect(within(steps[0]).getByText("Partly recorded")).toBeInTheDocument();
    for (const i of [2, 3, 4, 5])
      expect(within(steps[i]).getByText("Not reached yet")).toBeInTheDocument();
    expect(
      within(steps[2]).getByText(/No confirmed deposit has been recorded/),
    ).toBeInTheDocument();
    expect(
      within(steps[5]).getByText(/No confirmed release has been recorded/),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", {
        name: /deposit|release|approve|sign|pay/i,
      }),
    ).toBeNull();
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });
});
