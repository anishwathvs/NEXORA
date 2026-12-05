import { useQuery } from "@tanstack/react-query";
import type { MouseEvent, ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { QueryView } from "../../components/QueryView";
import {
  Alert,
  Badge,
  ButtonLink,
  Card,
  CommitmentStatusBadge,
  DescriptionList,
  EmptyState,
  ErrorState,
  ExecutionStatusBadge,
  Field,
  FundingStatusBadge,
  LoadingRows,
  PageHeader,
  ReviewStatusBadge,
  Select,
  SeverityBadge,
  Skeleton,
  type Tone,
} from "../../components/ui";
import { chainApi } from "../../lib/api/chain";
import { commitmentsApi } from "../../lib/api/commitments";
import {
  journeyApi,
  type JourneyCommitment,
  type ProjectRef,
} from "../../lib/api/journey";
import { projectsApi } from "../../lib/api/projects";
import { queryKeys } from "../../lib/api/queryKeys";
import { useWallet } from "../../lib/chain/context";
import { explorerTxUrl } from "../../lib/chain/wallet";
import {
  displayUser,
  formatAmount,
  formatDateTime,
  humanize,
} from "../../lib/format";
import { useDocumentTitle } from "../../lib/hooks";
import { NetworkLabel, ProvenanceBadge } from "../journey/ProvenanceBadge";
import {
  OwnershipBadge,
  RepositoryStatusBadges,
} from "../projects/RepositoryEvidence";
import {
  buildDemoModel,
  pickDefaultCommitment,
  STEP_KEYS,
  type DemoModel,
  type StepKey,
  type StepState,
} from "./demoModel";
import { StepIllustration } from "./StepIllustration";

const STEPS: Record<StepKey, { n: number; title: string; lead: string }> = {
  register: {
    n: 1,
    title: "Register projects",
    lead: "Library A is upstream; Projects B and C depend on it, one after the other.",
  },
  commit: {
    n: 2,
    title: "Write a commitment",
    lead: "Project B writes a WHEN / IF / THEN commitment with an approval threshold, a deadline and milestones.",
  },
  escrow: {
    n: 3,
    title: "Lock it in escrow",
    lead: "The promised amount is deposited into the escrow contract before anything happens.",
  },
  event: {
    n: 4,
    title: "An upstream event lands",
    lead: "A release in Library A arrives, is checked, and the affected downstream projects are worked out.",
  },
  migrate: {
    n: 5,
    title: "Migrate and get approved",
    lead: "Project B's migration pull request is reviewed by authorised maintainers.",
  },
  settle: {
    n: 6,
    title: "Money moves, chain reacts",
    lead: "The escrow releases the milestone, and Project C's commitment reacts to that confirmed payment.",
  },
};

const STATE: Record<StepState, { label: string; tone: Tone }> = {
  recorded: { label: "Recorded", tone: "success" },
  partial: { label: "Partly recorded", tone: "warning" },
  "not-reached": { label: "Not reached yet", tone: "outline" },
};

const linkCls =
  "text-primary-700 underline underline-offset-2 hover:decoration-2";

/** Moves to a step: scrolls it into view and puts keyboard focus on its heading. */
function goTo(e: MouseEvent<HTMLAnchorElement>, key: StepKey) {
  const el = document.getElementById(`step-${key}-title`);
  if (!el) return;
  e.preventDefault();
  const reduce = window.matchMedia?.(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  el.focus({ preventScroll: true });
}

export function DemoPage() {
  useDocumentTitle("Guided demo");
  const [params, setParams] = useSearchParams();
  const requested = params.get("commitment");
  const candidates = useQuery({
    queryKey: queryKeys.commitments.list({ demo: true, take: 100 }),
    queryFn: () => commitmentsApi.list({ take: 100 }),
  });
  const items = (candidates.data?.items ?? []).filter(
    (c) => c.triggeredByEventId !== null || c.onchainParentId !== null,
  );
  const chosen = requested ?? pickDefaultCommitment(items)?.id ?? null;

  return (
    <>
      <PageHeader
        title="Guided demo: Chain of Consequences"
        description="Library A ships a breaking release. Project B's escrowed commitment pays for its migration, and that confirmed payment sets off Project C's commitment. Every value below is read from NEXORA's records of a real run."
      />
      <Alert title="Read-only walkthrough" className="mb-5">
        <p>
          This page only reads recorded data. It sends no transactions, signs
          nothing and moves no funds; a step shows as recorded only when the
          records prove it. To act, use the app's workflows:{" "}
          <Link className={linkCls} to="/commitments">
            Commitment studio
          </Link>
          ,{" "}
          <Link className={linkCls} to="/migrations">
            Migration workspace
          </Link>
          ,{" "}
          <Link className={linkCls} to="/reviews">
            Maintainer review
          </Link>{" "}
          and{" "}
          <Link className={linkCls} to="/executions">
            Execution explorer
          </Link>
          .
        </p>
      </Alert>

      {candidates.isPending && !requested ? (
        <LoadingRows rows={4} label="Looking for a recorded journey" />
      ) : candidates.isError && !requested ? (
        <Card>
          <ErrorState
            error={candidates.error}
            onRetry={() => candidates.refetch()}
          />
        </Card>
      ) : !chosen ? (
        <Card>
          <EmptyState
            headingLevel={2}
            icon="flask"
            title="No chain of consequences has been recorded yet"
            description={
              <>
                Nothing here is invented, so the demo needs a real run first.
                Run the scenario in <code>frontend/</code> with{" "}
                <code>KEEP_RUNNING=1 node e2e/scenario.mjs</code> (see
                docs/ps-blk-01-scenario.md), or walk through the workflows:
                register projects, write and fund a commitment, record an
                upstream release, then submit and approve a migration.
              </>
            }
            action={
              <ButtonLink to="/commitments" icon="commitments">
                Open the Commitment studio
              </ButtonLink>
            }
          />
        </Card>
      ) : (
        <>
          {items.length > 1 ? (
            <div className="mb-5 max-w-xl">
              <Field
                label="Recorded journey"
                hint="Commitments set off by an event or a parent payment."
              >
                {(field) => (
                  <Select
                    {...field}
                    value={chosen}
                    onChange={(e) => setParams({ commitment: e.target.value })}
                  >
                    {!items.some((c) => c.id === chosen) ? (
                      <option value={chosen}>Commitment {chosen}</option>
                    ) : null}
                    {items.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.title} ({c.downstreamProject.name})
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
          ) : null}
          <Journey id={chosen} />
        </>
      )}
    </>
  );
}

function Journey({ id }: { id: string }) {
  const q = useQuery({
    queryKey: queryKeys.commitments.journey(id),
    queryFn: () => journeyApi.get(id),
  });
  return (
    <QueryView
      query={q}
      loading={<LoadingRows rows={6} label="Loading the recorded journey" />}
    >
      {(journey) => <Steps m={buildDemoModel(journey)} />}
    </QueryView>
  );
}

function Steps({ m }: { m: DemoModel }) {
  return (
    <div className="grid gap-6 lg:grid-cols-[13rem_minmax(0,1fr)]">
      <nav aria-label="Demo steps" className="lg:sticky lg:top-4 lg:self-start">
        <ol className="grid gap-1.5 sm:grid-cols-3 lg:grid-cols-1">
          {STEP_KEYS.map((k) => (
            <li key={k}>
              <a
                href={`#step-${k}`}
                onClick={(e) => goTo(e, k)}
                className="flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-[13px] hover:border-primary-300 hover:bg-primary-50 focus-visible:outline-2 focus-visible:outline-primary-600"
              >
                <span
                  aria-hidden
                  className="grid size-6 shrink-0 place-items-center rounded-full bg-primary-50 text-xs font-semibold text-primary-700"
                >
                  {STEPS[k].n}
                </span>
                <span className="min-w-0">
                  <span className="block font-medium text-ink">
                    <span className="sr-only">Step {STEPS[k].n}: </span>
                    {STEPS[k].title}
                  </span>
                  <span className="block text-xs text-ink-muted">
                    {STATE[m.states[k]].label}
                  </span>
                </span>
              </a>
            </li>
          ))}
        </ol>
      </nav>
      <ol className="space-y-6" aria-label="Demonstration steps">
        {STEP_KEYS.map((k, i) => (
          <li key={k}>
            <StepCard k={k} state={m.states[k]} next={STEP_KEYS[i + 1]}>
              <StepBody k={k} m={m} />
            </StepCard>
          </li>
        ))}
      </ol>
    </div>
  );
}

function StepCard({
  k,
  state,
  next,
  children,
}: {
  k: StepKey;
  state: StepState;
  next?: StepKey;
  children: ReactNode;
}) {
  const s = STEPS[k];
  return (
    <Card>
      <section
        id={`step-${k}`}
        aria-labelledby={`step-${k}-title`}
        data-testid={`demo-step-${k}`}
        data-state={state}
        className="scroll-mt-4"
      >
        <div className="grid gap-5 p-5 md:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]">
          <div className="aspect-[4/3] w-full overflow-hidden rounded-xl bg-primary-50">
            <StepIllustration step={k} />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-xs font-semibold tracking-wide text-primary-700 uppercase">
                Step {s.n} of 6
              </p>
              <Badge tone={STATE[state].tone} dot>
                {STATE[state].label}
              </Badge>
            </div>
            <h2
              id={`step-${k}-title`}
              tabIndex={-1}
              className="mt-1 text-lg font-semibold text-ink outline-none focus-visible:underline"
            >
              Step {s.n} — {s.title}
            </h2>
            <p className="mt-1 text-sm text-ink-muted">{s.lead}</p>
          </div>
        </div>
        <div className="space-y-4 border-t border-line px-5 py-4">
          {children}
        </div>
        {next ? (
          <div className="border-t border-line px-5 py-3 text-right text-[13px]">
            <a
              href={`#step-${next}`}
              onClick={(e) => goTo(e, next)}
              className={linkCls}
            >
              Next: Step {STEPS[next].n} — {STEPS[next].title}
            </a>
          </div>
        ) : null}
      </section>
    </Card>
  );
}

function StepBody({ k, m }: { k: StepKey; m: DemoModel }) {
  switch (k) {
    case "register":
      return <RegisterStep m={m} />;
    case "commit":
      return <CommitStep m={m} />;
    case "escrow":
      return <EscrowStep m={m} />;
    case "event":
      return <EventStep m={m} />;
    case "migrate":
      return <MigrateStep m={m} />;
    case "settle":
      return <SettleStep m={m} />;
  }
}

function NotRecorded({
  children,
  to,
  label,
}: {
  children: ReactNode;
  to: string;
  label: string;
}) {
  return (
    <p className="text-[13px] text-ink-muted">
      {children}{" "}
      <Link className={linkCls} to={to}>
        {label}
      </Link>
    </p>
  );
}

function OpenInApp({ to, children }: { to: string; children: ReactNode }) {
  return (
    <p className="text-[13px]">
      <Link className={linkCls} to={to}>
        {children}
      </Link>
    </p>
  );
}

/** The whole hash, never shortened, linked to the explorer when one is configured. */
function FullHash({ hash }: { hash: string }) {
  const { chain } = useWallet();
  const url = explorerTxUrl(chain ?? undefined, hash);
  const cls = "font-mono text-[12px] break-all";
  return url ? (
    <a
      href={url}
      target="_blank"
      rel="noreferrer noopener"
      className={`${cls} ${linkCls}`}
    >
      {hash}
    </a>
  ) : (
    <span className={`${cls} text-ink`} data-testid="tx-hash">
      {hash}
    </span>
  );
}

/* Step 1 ------------------------------------------------------------------ */

function RegisterStep({ m }: { m: DemoModel }) {
  if (!m.libraryA)
    return (
      <NotRecorded to="/projects" label="Register projects">
        No projects are part of this journey yet.
      </NotRecorded>
    );
  const rows: { role: string; ref: ProjectRef | null; relation: string }[] = [
    {
      role: "Library A · upstream",
      ref: m.libraryA,
      relation: "Upstream library",
    },
    {
      role: "Project B · downstream",
      ref: m.projectB,
      relation: m.projectB
        ? `Depends on ${m.libraryA.name}${m.versionRangeB ? ` (${m.versionRangeB})` : ""}`
        : "",
    },
    {
      role: "Project C · downstream of B",
      ref: m.projectC,
      relation:
        m.projectC && m.projectB
          ? `Depends on ${m.projectB.name}${m.versionRangeC ? ` (${m.versionRangeC})` : ""}`
          : "",
    },
  ];
  return (
    <>
      <ul
        className="grid gap-3 md:grid-cols-3"
        aria-label="Projects in this journey"
      >
        {rows.map((r) => (
          <li key={r.role} className="rounded-lg border border-line p-3">
            <p className="text-xs font-medium text-ink-muted">{r.role}</p>
            {r.ref ? (
              <ProjectFacts project={r.ref} relation={r.relation} />
            ) : (
              <p className="mt-1 text-[13px] text-ink-muted">
                Not part of this journey yet.
              </p>
            )}
          </li>
        ))}
      </ul>
      <p className="text-xs text-ink-muted">
        Dependency ranges are the ones NEXORA evaluated when the upstream event
        arrived. Repository badges show what GitHub's API answered at the last
        check; "control verified" needs a committed file or a signed webhook.
      </p>
    </>
  );
}

function ProjectFacts({
  project,
  relation,
}: {
  project: ProjectRef;
  relation: string;
}) {
  const q = useQuery({
    queryKey: queryKeys.projects.detail(project.id),
    queryFn: () => projectsApi.get(project.id),
  });
  return (
    <div className="mt-1 space-y-1.5">
      <p className="text-sm font-semibold text-ink">
        <Link className={linkCls} to={`/projects/${project.id}`}>
          {project.name}
        </Link>
      </p>
      <p className="font-mono text-[12px] break-all text-ink-body">
        github.com/{project.githubFullName}
      </p>
      <p className="text-[13px] text-ink-body">{relation}</p>
      {q.isPending ? (
        <Skeleton className="h-5 w-40" />
      ) : q.isError ? (
        <p className="text-xs text-ink-muted">
          Repository evidence could not be loaded.
        </p>
      ) : (
        <div className="flex flex-wrap gap-1.5 [&_span]:whitespace-normal">
          <RepositoryStatusBadges project={q.data} />
          <OwnershipBadge project={q.data} />
        </div>
      )}
    </div>
  );
}

/* Step 2 ------------------------------------------------------------------ */

function CommitStep({ m }: { m: DemoModel }) {
  const b = m.commitmentB;
  if (!b)
    return (
      <NotRecorded to="/commitments/new" label="Write a commitment">
        No commitment has been recorded for this journey.
      </NotRecorded>
    );
  return <CommitmentTerms c={b} />;
}

function CommitmentTerms({ c }: { c: JourneyCommitment }) {
  const q = useQuery({
    queryKey: queryKeys.commitments.detail(c.id),
    queryFn: () => commitmentsApi.get(c.id),
  });
  const d = q.data;
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        <CommitmentStatusBadge value={c.status} />
        <Badge tone="outline">Sponsor: {c.sponsor.name}</Badge>
      </div>
      <dl className="grid gap-3 sm:grid-cols-3" aria-label="Commitment terms">
        {[
          {
            label: "WHEN",
            value: `${humanize(c.triggerEventType)} in ${c.upstream.name}`,
          },
          {
            label: "IF",
            value: d
              ? [
                  d.minSeverity
                    ? `severity is ${humanize(d.minSeverity)} or higher`
                    : "any severity",
                  d.requireMajorVersionBump
                    ? "the release is a major version bump"
                    : null,
                  `the release falls in ${c.downstream.name}'s dependency range`,
                ]
                  .filter(Boolean)
                  .join("; ")
              : "…",
          },
          {
            label: "THEN",
            value: `${c.sponsor.name} pays ${formatAmount(c.amount, c.tokenSymbol)} for ${c.downstream.name}'s migration`,
          },
        ].map((t) => (
          <div
            key={t.label}
            className="rounded-lg border border-primary-200 bg-primary-50/60 px-3 py-2.5"
          >
            <dt className="text-xs font-bold tracking-wide text-primary-700">
              {t.label}
            </dt>
            <dd className="mt-0.5 text-[13px] text-ink">{t.value}</dd>
          </div>
        ))}
      </dl>
      <DescriptionList
        columns={3}
        items={[
          {
            label: "Approval threshold",
            value: `${c.requiredApprovals} authorised maintainer approval${c.requiredApprovals === 1 ? "" : "s"}`,
          },
          {
            label: "Deadline",
            value: d
              ? d.deadlineAt
                ? `${formatDateTime(d.deadlineAt)} (${d.deadlineDays} days after trigger)`
                : `${d.deadlineDays} days after the trigger`
              : "…",
          },
          { label: "Title", value: c.title },
        ]}
      />
      <section aria-labelledby="demo-milestones">
        <h3
          id="demo-milestones"
          className="mb-1.5 text-[13px] font-semibold text-ink"
        >
          Milestone allocation
        </h3>
        <ul className="space-y-1 text-[13px]">
          {c.milestones.map((ms) => (
            <li key={ms.index} className="flex flex-wrap items-center gap-2">
              <span className="text-ink">
                {ms.index + 1}. {ms.title} —{" "}
                {formatAmount(ms.amount, c.tokenSymbol)}
              </span>
              <Badge
                tone={
                  ms.status === "RELEASED"
                    ? "success"
                    : ms.status === "EXPIRED"
                      ? "warning"
                      : "outline"
                }
              >
                {humanize(ms.status)}
              </Badge>
              <span className="text-ink-muted">
                {ms.requiredApprovals} approval
                {ms.requiredApprovals === 1 ? "" : "s"}
                {ms.deadlineAt ? ` · due ${formatDateTime(ms.deadlineAt)}` : ""}
              </span>
            </li>
          ))}
        </ul>
      </section>
      {q.isError ? (
        <p className="text-xs text-ink-muted">
          Some terms could not be loaded: the condition and deadline are not
          shown.
        </p>
      ) : null}
      <OpenInApp to={`/commitments/${c.id}`}>
        Open this commitment in the app
      </OpenInApp>
    </>
  );
}

/* Step 3 ------------------------------------------------------------------ */

function EscrowStep({ m }: { m: DemoModel }) {
  const b = m.commitmentB;
  const config = useQuery({
    queryKey: queryKeys.chain.config,
    queryFn: () => chainApi.config(),
  });
  const detail = useQuery({
    queryKey: queryKeys.commitments.detail(b?.id ?? ""),
    queryFn: () => commitmentsApi.get(b!.id),
    enabled: !!b,
  });
  if (!b || m.deposits.length === 0)
    return (
      <NotRecorded
        to={b ? `/commitments/${b.id}` : "/commitments"}
        label="Fund it from the commitment page"
      >
        No confirmed deposit has been recorded.
      </NotRecorded>
    );
  const bal = b.funding.balances;
  const sameChain =
    b.network &&
    config.data?.enabled &&
    config.data.chainId === b.network.chainId;
  const escrowAddress = sameChain
    ? config.data?.contracts?.EscrowManager
    : null;
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        <FundingStatusBadge value={b.funding.status} />
        <NetworkLabel network={b.network} />
        {b.network ? (
          <ProvenanceBadge value="ONCHAIN" />
        ) : (
          <Badge tone="outline">Recorded off-chain</Badge>
        )}
      </div>
      <dl
        className="grid grid-cols-2 gap-2 text-[13px] sm:grid-cols-4"
        aria-label="Escrow balances"
      >
        {(["deposited", "released", "refunded", "held"] as const).map((k) => (
          <div key={k} className="rounded-lg border border-line px-3 py-2">
            <dt className="text-ink-muted">{humanize(k)}</dt>
            <dd className="font-semibold text-ink">
              {formatAmount(bal[k], b.tokenSymbol)}
            </dd>
          </div>
        ))}
      </dl>
      <DescriptionList
        items={[
          {
            label: "Token",
            value: detail.data?.tokenAddress ? (
              <span className="font-mono text-[12px] break-all">
                {b.tokenSymbol} · {detail.data.tokenAddress}
              </span>
            ) : (
              b.tokenSymbol
            ),
          },
          {
            label: "Escrow contract",
            value: escrowAddress ? (
              <span className="font-mono text-[12px] break-all">
                {escrowAddress}
              </span>
            ) : b.network ? (
              "Not shown: the server is configured for a different chain"
            ) : (
              "None: this commitment is off-chain"
            ),
          },
          { label: "On-chain commitment id", value: b.onchain.id ?? "—" },
          {
            label: "Balance check",
            value: bal.invariantHolds
              ? "Deposited = released + refunded + held"
              : "Does not balance — investigate",
          },
        ]}
      />
      <section aria-labelledby="demo-deposits">
        <h3
          id="demo-deposits"
          className="mb-1.5 text-[13px] font-semibold text-ink"
        >
          Confirmed deposits
        </h3>
        <ul className="space-y-1.5 text-[13px]">
          {m.deposits.map((d, i) => (
            <li
              key={`${d.txHash ?? "off"}-${i}`}
              className="flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:gap-2"
            >
              <span className="font-medium text-ink">
                {formatAmount(d.amount, b.tokenSymbol)}
              </span>
              {d.txHash ? (
                <FullHash hash={d.txHash} />
              ) : (
                <span className="text-ink-muted">
                  no transaction hash (off-chain record)
                </span>
              )}
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

/* Step 4 ------------------------------------------------------------------ */

function EventStep({ m }: { m: DemoModel }) {
  const e = m.event;
  if (!e)
    return (
      <NotRecorded to="/events" label="Open the Event monitor">
        No upstream event has set this commitment off yet.
      </NotRecorded>
    );
  const affected = e.impact?.affectedProjects ?? [];
  const unaffected = e.impact?.unaffectedProjects ?? [];
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        <ProvenanceBadge value={e.provenance} />
        <SeverityBadge value={e.severity} />
        <Badge tone="outline">{humanize(e.type)}</Badge>
      </div>
      <DescriptionList
        items={[
          { label: "Release", value: e.title },
          {
            label: "Version",
            value: e.version
              ? `${e.previousVersion ?? "previous version not recorded"} → ${e.version}`
              : e.affectedRange
                ? `vulnerable ${e.affectedRange}`
                : "—",
          },
          {
            label: "Event source",
            value: e.automated
              ? e.source === "GITHUB"
                ? "Delivered automatically by a signed GitHub webhook"
                : `${humanize(e.source)} (automatic)`
              : `${humanize(e.source)}, registered by ${displayUser(e.registeredBy)}`,
          },
          {
            label: "Verification",
            value: `${humanize(e.verificationStatus)}${e.verificationDetail ? ` — ${e.verificationDetail}` : ""}`,
          },
          ...(e.sourceUrl
            ? [
                {
                  label: "Source",
                  value: (
                    <a
                      className={`break-all ${linkCls}`}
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
          { label: "Recorded", value: formatDateTime(e.createdAt) },
        ]}
      />
      <div className="grid gap-4 md:grid-cols-2">
        <section aria-labelledby="demo-affected">
          <h3
            id="demo-affected"
            className="mb-1.5 text-[13px] font-semibold text-ink"
          >
            Affected downstream projects ({affected.length})
          </h3>
          <ul className="space-y-1 text-[13px]">
            {affected.length === 0 ? (
              <li className="text-ink-muted">None recorded</li>
            ) : null}
            {affected.map((p) => (
              <li key={p.projectId}>
                <span className="font-medium text-ink">{p.name}</span>{" "}
                <span className="text-ink-muted">
                  {p.depth === 1
                    ? `direct${p.versionRange ? `, ${p.versionRange}` : ""}`
                    : `transitive, depth ${p.depth}`}
                </span>
              </li>
            ))}
          </ul>
        </section>
        <section aria-labelledby="demo-unaffected">
          <h3
            id="demo-unaffected"
            className="mb-1.5 text-[13px] font-semibold text-ink"
          >
            Not affected ({unaffected.length})
          </h3>
          <ul className="space-y-1 text-[13px]">
            {unaffected.length === 0 ? (
              <li className="text-ink-muted">None</li>
            ) : null}
            {unaffected.map((p) => (
              <li key={p.projectId}>
                <span className="font-medium text-ink">{p.name}</span>{" "}
                <span className="text-ink-muted">{p.reason ?? ""}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
      <OpenInApp to={`/events/${e.id}`}>Open this event in the app</OpenInApp>
    </>
  );
}

/* Step 5 ------------------------------------------------------------------ */

function MigrateStep({ m }: { m: DemoModel }) {
  const b = m.commitmentB;
  const mig = m.migration;
  if (!b || !mig)
    return (
      <NotRecorded to="/migrations" label="Open the Migration workspace">
        No migration pull request has been submitted.
      </NotRecorded>
    );
  const needed =
    b.milestones.find((x) => x.index === mig.milestoneIndex)
      ?.requiredApprovals ?? b.requiredApprovals;
  const verified = mig.metadataStatus === "FETCHED";
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        <ReviewStatusBadge value={mig.reviewStatus} />
        {verified ? (
          <ProvenanceBadge value="GITHUB_VERIFIED" />
        ) : (
          <Badge tone="warning">Not confirmed with GitHub</Badge>
        )}
      </div>
      <DescriptionList
        items={[
          {
            label: "Pull request",
            value: (
              <a
                className={`break-all ${linkCls}`}
                href={mig.prUrl}
                target="_blank"
                rel="noreferrer noopener"
              >
                {mig.prUrl}
              </a>
            ),
          },
          {
            label: "Merged",
            value: verified
              ? mig.merged
                ? `Yes (GitHub reports the PR as ${mig.prState ?? "closed"} and merged)`
                : `No (GitHub reports the PR as ${mig.prState ?? "unknown"})`
              : "Unknown: GitHub has not confirmed this pull request",
          },
          {
            label: "Milestone",
            value: `${mig.milestoneIndex + 1}. ${b.milestones.find((x) => x.index === mig.milestoneIndex)?.title ?? ""}`,
          },
          {
            label: "Submitted by",
            value: `${displayUser(mig.submittedBy)}${mig.githubAuthor && verified ? ` · GitHub author ${mig.githubAuthor}` : ""}`,
          },
          { label: "Approvals", value: `${m.approvals} of ${needed} required` },
          {
            label: "Authorised approvers (on-chain)",
            value: b.onchain.approvers.length ? (
              <ul className="space-y-0.5">
                {b.onchain.approvers.map((a) => (
                  <li key={a} className="font-mono text-[12px] break-all">
                    {a}
                  </li>
                ))}
              </ul>
            ) : (
              "Not registered on-chain"
            ),
          },
        ]}
      />
      <section aria-labelledby="demo-approvals">
        <h3
          id="demo-approvals"
          className="mb-1.5 text-[13px] font-semibold text-ink"
        >
          Maintainer decisions
        </h3>
        <ul className="space-y-1.5 text-[13px]">
          {mig.approvals.length === 0 ? (
            <li className="text-ink-muted">No decision recorded yet.</li>
          ) : null}
          {mig.approvals.map((a, i) => (
            <li key={i} className="flex flex-wrap items-center gap-2">
              <Badge
                tone={
                  a.decision === "APPROVE"
                    ? "success"
                    : a.decision === "REJECT"
                      ? "danger"
                      : "warning"
                }
              >
                {humanize(a.decision)}
              </Badge>
              <span className="text-ink">
                {a.approver.displayName ? `${a.approver.displayName} ` : null}
                <span className="font-mono text-[12px] break-all">
                  {a.approver.walletAddress}
                </span>{" "}
                <span className="text-ink-muted">
                  for {a.approverProject.name}
                </span>
              </span>
              {a.signed ? (
                <Badge tone="teal">EIP-712 release signature recorded</Badge>
              ) : (
                <Badge tone="outline">No release signature</Badge>
              )}
            </li>
          ))}
        </ul>
      </section>
      <OpenInApp to={`/migrations/${mig.id}`}>
        Open this migration in the app
      </OpenInApp>
    </>
  );
}

/* Step 6 ------------------------------------------------------------------ */

function SettleStep({ m }: { m: DemoModel }) {
  const b = m.commitmentB;
  const x = m.payment;
  if (!b || !x)
    return (
      <NotRecorded to="/executions" label="Open the Execution explorer">
        No confirmed release has been recorded.
      </NotRecorded>
    );
  const failedBefore = b.executions.filter(
    (e) => e.milestoneIndex === x.milestoneIndex && e.status === "FAILED",
  );
  const c = m.commitmentC;
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        <ExecutionStatusBadge value={x.status} />
        <NetworkLabel network={b.network} />
      </div>
      <DescriptionList
        items={[
          {
            label: "Released",
            value: `${formatAmount(x.amount, x.tokenSymbol)} for milestone ${x.milestoneIndex + 1}`,
          },
          {
            label: "Recipient",
            value: x.recipientAddress ? (
              <span className="font-mono text-[12px] break-all">
                {x.recipientAddress}
              </span>
            ) : (
              "—"
            ),
          },
          {
            label: "Release transaction",
            value: x.txHash ? <FullHash hash={x.txHash} /> : "—",
          },
          {
            label: "Finalized",
            value: `${x.blockNumber ? `Block ${x.blockNumber}, ` : ""}confirmed ${formatDateTime(x.confirmedAt)}`,
          },
          ...(failedBefore.length
            ? [
                {
                  label: "Earlier attempts",
                  value: `${failedBefore.length} failed (${failedBefore.map((f) => f.failureReason ?? "no reason recorded").join("; ")}) and ${failedBefore.length === 1 ? "was" : "were"} retried`,
                },
              ]
            : []),
        ]}
      />
      <section
        aria-labelledby="demo-reaction"
        className="rounded-lg border border-teal-100 bg-teal-50/60 p-3.5"
      >
        <h3 id="demo-reaction" className="text-[13px] font-semibold text-ink">
          Project C's downstream reaction
        </h3>
        {m.reaction ? (
          <div className="mt-2 space-y-2 text-[13px]">
            <p className="flex flex-wrap items-center gap-1.5">
              <ProvenanceBadge value={m.reaction.provenance} />
              <span className="text-ink">{m.reaction.title}</span>
            </p>
            {c ? (
              <DescriptionList
                items={[
                  {
                    label: `Commitment for ${c.downstream.name}`,
                    value: (
                      <Link className={linkCls} to={`/commitments/${c.id}`}>
                        {c.title}
                      </Link>
                    ),
                  },
                  {
                    label: "Status",
                    value: <CommitmentStatusBadge value={c.status} />,
                  },
                  {
                    label: "Trigger transaction",
                    value: m.childTrigger?.txHash ? (
                      <FullHash hash={m.childTrigger.txHash} />
                    ) : (
                      "No confirmed trigger transaction yet"
                    ),
                  },
                  {
                    label: "Escrowed for C",
                    value: formatAmount(
                      c.funding.balances.deposited,
                      c.tokenSymbol,
                    ),
                  },
                ]}
              />
            ) : (
              <p className="text-ink-muted">
                The reaction event was recorded, but no downstream commitment
                was set off by it.
              </p>
            )}
          </div>
        ) : (
          <p className="mt-1 text-[13px] text-ink-muted">
            No reaction has been recorded for this payment.
          </p>
        )}
      </section>
      <OpenInApp to={`/executions/${x.id}`}>
        Open this execution in the app
      </OpenInApp>
    </>
  );
}
