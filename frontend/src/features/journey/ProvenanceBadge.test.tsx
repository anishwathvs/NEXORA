import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { NetworkLabel, ProvenanceBadge } from "./ProvenanceBadge";

describe("provenance labels never upgrade an event", () => {
  it("labels each source distinctly", () => {
    render(
      <>
        <ProvenanceBadge value="GITHUB_VERIFIED" />
        <ProvenanceBadge value="GITHUB_UNVERIFIED" />
        <ProvenanceBadge value="MANUAL" />
        <ProvenanceBadge value="SIMULATED" />
        <ProvenanceBadge value="CHAIN_REACTION" />
      </>,
    );
    for (const label of [
      "GitHub-verified",
      "GitHub · not verified yet",
      "Manual entry",
      "Simulated (demo)",
      "Chain reaction",
    ])
      expect(screen.getByText(label)).toBeInTheDocument();
  });

  it("names the network a transaction ran on", () => {
    render(
      <>
        <NetworkLabel network={{ chainId: 31337, name: "Local Hardhat" }} />
        <NetworkLabel network={null} />
      </>,
    );
    expect(screen.getByText("Local Hardhat · chain 31337")).toBeInTheDocument();
    expect(screen.getByText("Off-chain only")).toBeInTheDocument();
    expect(screen.queryByText(/Polygon Amoy/)).not.toBeInTheDocument();
  });
});
