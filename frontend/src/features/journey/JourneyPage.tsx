import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { TxHash } from "../../components/chain/TxStatus";
import { QueryView } from "../../components/QueryView";
import {
  Alert,
  Badge,
  Card,
  CardBody,
  CardHeader,
  CommitmentStatusBadge,
  DescriptionList,
  ExecutionStatusBadge,
  FundingStatusBadge,
  LoadingRows,
  PageHeader,
  ReviewStatusBadge,
  SeverityBadge,
} from "../../components/ui";
import {
  journeyApi,
  type Journey,
  type JourneyCommitment,
  type JourneyEvent,
} from "../../lib/api/journey";
import { queryKeys } from "../../lib/api/queryKeys";
import {
  displayUser,
  formatAmount,
  formatDateTime,
  humanize,
  shortAddress,
} from "../../lib/format";
import { useDocumentTitle } from "../../lib/hooks";
import { NetworkLabel, ProvenanceBadge } from "./ProvenanceBadge";

type Step =
  | { kind: "event"; node: JourneyEvent; cause: string | null }
  | { kind: "commitment"; node: JourneyCommitment; cause: string | null };

/** Depth-first: event → commitments it triggered → reactions to their payments → … */
function flatten(journey: Journey): Step[] {
  const steps: Step[] = [];
  const visitCommitment = (c: JourneyCommitment, cause: string | null) => {
    steps.push({ kind: "commitment", node: c, cause });
    for (const x of c.executions)
      for (const r of x.reactions)
        visitEvent(
          r,
          `Caused by the confirmed release of milestone ${x.milestoneIndex + 1} of "${c.title}"`,
        );
  };
  const visitEvent = (e: JourneyEvent, cause: string | null) => {
    steps.push({ kind: "event", node: e, cause });
    for (const c of e.commitments)
      visitCommitment(c, `Triggered by "${e.title}"`);
  };
  if (journey.root) visitEvent(journey.root, null);
  for (const c of journey.commitments) visitCommitment(c, null);
  return steps;
}

export function JourneyPage() {
  const { id = "" } = useParams();
  useDocumentTitle("Chain of consequences");
  const q = useQuery({
    queryKey: queryKeys.commitments.journey(id),
    queryFn: () => journeyApi.get(id),
  });
  return (
    <>
      <PageHeader
        breadcrumbs={[
          { label: "Commitment studio", to: "/commitments" },
          { label: "Commitment", to: `/commitments/${id}` },
          { label: "Chain of consequences" },
        ]}
        title="Chain of consequences"
        description="From the upstream event to every commitment it set off, assembled from recorded events, approvals and confirmed transactions."
      />
      <QueryView
        query={q}
        loading={
          <LoadingRows rows={6} label="Loading the chain of consequences" />
        }
      >
        {(journey) => {
          const steps = flatten(journey);
          return (
            <ol className="space-y-6" aria-label="Chain of consequences">
              {steps.map((s, i) => (
                <li key={`${s.kind}-${s.node.id}`}>
                  {s.cause ? (
                    <p className="mb-2 flex items-center gap-2 text-[13px] text-ink-muted">
                      <span aria-hidden>↓</span>
                      {s.cause}
                    </p>
                  ) : null}
                  {s.kind === "event" ? (
                    <EventStep step={i + 1} e={s.node} />
                  ) : (
                    <CommitmentStep
                      step={i + 1}
                      c={s.node}
                      focus={s.node.id === journey.focusCommitmentId}
                    />
                  )}
                </li>
              ))}
            </ol>
          );
        }}
      </QueryView>
    </>
  );
}

function EventStep({ step, e }: { step: number; e: JourneyEvent }) {
  const affected = e.impact?.affectedProjects ?? [];
  const unaffected = e.impact?.unaffectedProjects ?? [];
  return (
    <Card>
      <CardHeader
        title={
          <span>
            <span className="text-ink-muted">Step {step} · Event · </span>
            {e.title}
          </span>
        }
        description={
          <span className="mt-1 flex flex-wrap items-center gap-1.5">
            <ProvenanceBadge value={e.provenance} />
            <SeverityBadge value={e.severity} />
            <Badge tone="outline">{humanize(e.type)}</Badge>
          </span>
        }
        actions={
          <Link
            to={`/events/${e.id}`}
            className="text-[13px] text-primary-700 underline underline-offset-2 hover:decoration-2"
          >
            Event details
          </Link>
        }
      />
      <CardBody className="space-y-4">
        <DescriptionList
          items={[
            {
              label: "Project",
              value: (
                <Link
                  className="text-primary-700 underline underline-offset-2 hover:decoration-2"
                  to={`/projects/${e.project.id}`}
                >
                  {e.project.name}
                </Link>
              ),
            },
            {
              label: "Version",
              value: e.version
                ? `${e.previousVersion ?? "?"} → ${e.version}`
                : e.affectedRange
                  ? `vulnerable ${e.affectedRange}`
                  : "—",
            },
            {
              label: "How it arrived",
              value: e.automated
                ? e.source === "CHAIN_REACTION"
                  ? "Created automatically by the reaction engine"
                  : "Delivered automatically (signed GitHub webhook)"
                : `Registered by ${displayUser(e.registeredBy)}`,
            },
            {
              label: "Evidence check",
              value: e.verificationDetail ?? humanize(e.verificationStatus),
            },
            ...(e.sourceExecution?.txHash
              ? [
                  {
                    label: "Caused by transaction",
                    value: <TxHash hash={e.sourceExecution.txHash} />,
                  },
                ]
              : []),
            ...(e.sourceUrl
              ? [
                  {
                    label: "Source",
                    value: (
                      <a
                        className="break-all text-primary-700 underline underline-offset-2 hover:decoration-2"
                        href={e.sourceUrl}
                        target="_blank"
                        rel="noreferrer noopener"
                      >
                        {e.sourceUrl}
                      </a>
                    ),
                  },
                ]
              : []),
          ]}
        />
        {affected.length + unaffected.length > 0 ? (
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <h3 className="mb-1.5 text-[13px] font-semibold text-ink">
                Affected ({affected.length})
              </h3>
              <ul className="space-y-1 text-[13px]">
                {affected.map((p) => (
                  <li key={p.projectId}>
                    <span className="font-medium text-ink">{p.name}</span>{" "}
                    <span className="text-ink-muted">
                      {p.depth === 1
                        ? `direct${p.versionRange ? `, ${p.versionRange}` : ""}`
                        : `transitive, depth ${p.depth}`}
                      {p.reason ? ` — ${p.reason}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h3 className="mb-1.5 text-[13px] font-semibold text-ink">
                Not affected ({unaffected.length})
              </h3>
              <ul className="space-y-1 text-[13px]">
                {unaffected.length === 0 ? (
                  <li className="text-ink-muted">None</li>
                ) : null}
                {unaffected.map((p) => (
                  <li key={p.projectId}>
                    <span className="font-medium text-ink">{p.name}</span>{" "}
                    <span className="text-ink-muted">
                      {p.reason ? `— ${p.reason}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        ) : null}
        {e.commitments.length === 0 ? (
          <p className="text-[13px] text-ink-muted">
            No commitment was triggered by this event.
          </p>
        ) : null}
      </CardBody>
    </Card>
  );
}

function CommitmentStep({
  step,
  c,
  focus,
}: {
  step: number;
  c: JourneyCommitment;
  focus: boolean;
}) {
  const b = c.funding.balances;
  return (
    <Card className={focus ? "ring-2 ring-primary-200" : undefined}>
      <CardHeader
        title={
          <span>
            <span className="text-ink-muted">Step {step} · Commitment · </span>
            {c.title}
          </span>
        }
        description={
          <span className="mt-1 flex flex-wrap items-center gap-1.5">
            <CommitmentStatusBadge value={c.status} />
            <FundingStatusBadge value={c.funding.status} />
            <NetworkLabel network={c.network} />
            {c.onchain.status ? (
              <Badge tone="outline">
                On-chain: {humanize(c.onchain.status)}
              </Badge>
            ) : null}
          </span>
        }
        actions={
          <Link
            to={`/commitments/${c.id}`}
            className="text-[13px] text-primary-700 underline underline-offset-2 hover:decoration-2"
          >
            Commitment details
          </Link>
        }
      />
      <CardBody className="space-y-5">
        <DescriptionList
          items={[
            {
              label: "WHEN",
              value: `${humanize(c.triggerEventType)} in ${c.upstream.name}`,
            },
            {
              label: "THEN",
              value: `${c.sponsor.name} pays ${formatAmount(c.amount, c.tokenSymbol)} for ${c.downstream.name}'s migration`,
            },
            {
              label: "Approvals",
              value: `${c.requiredApprovals} required; on-chain approvers ${c.onchain.approvers.length ? c.onchain.approvers.map(shortAddress).join(", ") : "not registered"}`,
            },
            ...(c.onchain.parentCommitment
              ? [
                  {
                    label: "Linked parent",
                    value: (
                      <span>
                        milestone {c.onchain.parentMilestone || "all"} of{" "}
                        <Link
                          className="text-primary-700 underline underline-offset-2 hover:decoration-2"
                          to={`/commitments/${c.onchain.parentCommitment.id}`}
                        >
                          {c.onchain.parentCommitment.title}
                        </Link>
                      </span>
                    ),
                  },
                ]
              : []),
            ...(c.onchain.registeredTxHash
              ? [
                  {
                    label: "Registered in",
                    value: <TxHash hash={c.onchain.registeredTxHash} />,
                  },
                ]
              : []),
          ]}
        />

        <section aria-label="Escrow">
          <h3 className="mb-1.5 text-[13px] font-semibold text-ink">
            Escrow ({c.tokenSymbol}, confirmed records)
          </h3>
          <dl className="grid grid-cols-2 gap-2 text-[13px] sm:grid-cols-4">
            {(["deposited", "released", "refunded", "held"] as const).map(
              (k) => (
                <div
                  key={k}
                  className="rounded-lg border border-line px-3 py-2"
                >
                  <dt className="text-ink-muted">{humanize(k)}</dt>
                  <dd className="font-semibold text-ink">
                    {formatAmount(b[k])}
                  </dd>
                </div>
              ),
            )}
          </dl>
          <p className="mt-1.5 text-xs text-ink-muted">
            Deposited = released + refunded + held:{" "}
            {b.invariantHolds ? (
              "holds"
            ) : (
              <strong className="text-danger-700">does not hold</strong>
            )}
          </p>
        </section>

        <section aria-label="Milestones">
          <h3 className="mb-1.5 text-[13px] font-semibold text-ink">
            Milestones
          </h3>
          <ul className="space-y-1 text-[13px]">
            {c.milestones.map((m) => (
              <li key={m.index} className="flex flex-wrap items-center gap-2">
                <span className="text-ink">
                  {m.index + 1}. {m.title} —{" "}
                  {formatAmount(m.amount, c.tokenSymbol)}
                </span>
                <Badge
                  tone={
                    m.status === "RELEASED"
                      ? "success"
                      : m.status === "EXPIRED"
                        ? "warning"
                        : "outline"
                  }
                >
                  {humanize(m.status)}
                </Badge>
              </li>
            ))}
          </ul>
        </section>

        <section aria-label="Migration evidence and approvals">
          <h3 className="mb-1.5 text-[13px] font-semibold text-ink">
            Migration evidence and approvals
          </h3>
          {c.migrations.length === 0 ? (
            <p className="text-[13px] text-ink-muted">
              No pull request submitted yet.
            </p>
          ) : null}
          <ul className="space-y-3">
            {c.migrations.map((m) => (
              <li
                key={m.id}
                className="rounded-lg border border-line p-3 text-[13px]"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    className="break-all text-primary-700 underline underline-offset-2 hover:decoration-2"
                    href={m.prUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                  >
                    {m.prUrl}
                  </a>
                  <ReviewStatusBadge value={m.reviewStatus} />
                </div>
                <p className="mt-1 text-ink-muted">
                  Milestone {m.milestoneIndex + 1} · submitted by{" "}
                  {displayUser(m.submittedBy)} ·{" "}
                  {m.metadataStatus === "FETCHED"
                    ? `GitHub metadata: ${m.merged ? "merged" : (m.prState ?? "unknown state")}${m.githubAuthor ? `, author ${m.githubAuthor}` : ""}`
                    : "GitHub metadata unavailable"}
                </p>
                {m.approvals.length > 0 ? (
                  <ul className="mt-1.5 space-y-0.5">
                    {m.approvals.map((a) => (
                      <li key={a.approver.walletAddress}>
                        {humanize(a.decision)} by {displayUser(a.approver)}{" "}
                        (maintainer of {a.approverProject.name})
                        {a.signed ? " · EIP-712 release signature" : ""}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        </section>

        <section aria-label="Executions">
          <h3 className="mb-1.5 text-[13px] font-semibold text-ink">
            Payments
          </h3>
          {c.executions.length === 0 ? (
            <p className="text-[13px] text-ink-muted">No release yet.</p>
          ) : null}
          <ul className="space-y-2">
            {c.executions.map((x) => (
              <li
                key={x.id}
                className="flex flex-wrap items-center gap-2 text-[13px]"
              >
                <ExecutionStatusBadge value={x.status} />
                <span className="text-ink">
                  Milestone {x.milestoneIndex + 1}:{" "}
                  {formatAmount(x.amount, x.tokenSymbol)} to{" "}
                  {shortAddress(x.recipientAddress)}
                </span>
                {x.txHash ? <TxHash hash={x.txHash} /> : null}
                {x.confirmedAt ? (
                  <span className="text-ink-muted">
                    confirmed {formatDateTime(x.confirmedAt)}
                  </span>
                ) : null}
                {x.failureReason ? (
                  <span className="text-danger-700">{x.failureReason}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </section>

        {c.transactions.length > 0 ? (
          <section aria-label="Transactions sent by NEXORA">
            <h3 className="mb-1.5 text-[13px] font-semibold text-ink">
              Transactions sent by NEXORA ({c.network?.name ?? "no chain"})
            </h3>
            <ul className="space-y-1 text-[13px]">
              {c.transactions.map((t) => (
                <li key={t.id} className="flex flex-wrap items-center gap-2">
                  <Badge
                    tone={
                      t.status === "CONFIRMED"
                        ? "success"
                        : t.status === "FAILED"
                          ? "danger"
                          : "warning"
                    }
                  >
                    {humanize(t.status)}
                  </Badge>
                  <span className="text-ink">{humanize(t.kind)}</span>
                  {t.txHash ? <TxHash hash={t.txHash} /> : null}
                  {t.error ? (
                    <span className="text-ink-muted">{t.error}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {c.network === null ? (
          <Alert tone="info" title="Off-chain only">
            This commitment is not registered on a blockchain; its escrow
            figures are NEXORA records, not contract balances.
          </Alert>
        ) : null}
      </CardBody>
    </Card>
  );
}
