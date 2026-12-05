import { Badge, type Tone } from "../../components/ui";
import type { Provenance } from "../../lib/api/journey";

const META: Record<Provenance, { label: string; tone: Tone; title: string }> = {
  GITHUB_VERIFIED: {
    label: "GitHub-verified",
    tone: "success",
    title: "NEXORA confirmed this against GitHub's API",
  },
  GITHUB_UNVERIFIED: {
    label: "GitHub · not verified yet",
    tone: "warning",
    title: "Claims to come from GitHub; not yet confirmed against GitHub's API",
  },
  GITHUB_VERIFICATION_FAILED: {
    label: "GitHub verification failed",
    tone: "danger",
    title: "GitHub does not confirm this event",
  },
  MANUAL: {
    label: "Manual entry",
    tone: "outline",
    title: "Entered by a person; not checked against GitHub",
  },
  SIMULATED: {
    label: "Simulated (demo)",
    tone: "neutral",
    title: "A demonstration event, not a real release",
  },
  CHAIN_REACTION: {
    label: "Chain reaction",
    tone: "teal",
    title: "Created automatically from a release confirmed on-chain",
  },
  ONCHAIN: {
    label: "On-chain",
    tone: "navy",
    title: "Read from a final contract log",
  },
};

export function ProvenanceBadge({ value }: { value: Provenance }) {
  const m = META[value];
  return (
    <Badge tone={m.tone} dot title={m.title}>
      {m.label}
    </Badge>
  );
}

/** "Local Hardhat · chain 31337", "Polygon Amoy · chain 80002", or off-chain. */
export function NetworkLabel({
  network,
}: {
  network: { chainId: number; name: string } | null;
}) {
  return network ? (
    <Badge tone={network.chainId === 31337 ? "outline" : "blue"}>
      {network.name} · chain {network.chainId}
    </Badge>
  ) : (
    <Badge tone="outline">Off-chain only</Badge>
  );
}
