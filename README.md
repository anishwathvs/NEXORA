# NEXORA — PS-BLK-01 "Chain of Consequences"

**Problem statement PS-BLK-01:** an event-driven economic coordination protocol
that lets open-source projects make **enforceable cross-project commitments**.
NEXORA implements it: when Library A ships a critical release, Project B's
pre-agreed **WHEN / IF / THEN** commitment fires, a contributor's migration PR
is paid from **escrow** only after **authorised maintainers sign** it, and that
payment automatically triggers **Project C's** commitment downstream.

Everything below runs and is tested against a **local Hardhat chain** with the
real contracts. It is **not deployed to Polygon Amoy or Cloud Run yet**
(prepared, not executed; see [Status](#status)). Real run output:
[docs/evidence/](docs/evidence/).

## How a consequence travels

```mermaid
flowchart LR
  A["Library A<br/>critical release v2.0.0"] -->|signed webhook, or a<br/>simulated event| EA["Event Adapter<br/>(backend)"]
  EA --> DI["Dependency impact analysis<br/>version ranges, direct + transitive<br/>(backend, off-chain)"]
  DI --> B["Project B commitment<br/>WHEN / IF evaluated off-chain<br/>maintainers notified"]
  B -->|oracle key: trigger| ES["Escrow<br/>EscrowManager (on-chain)"]
  ES --> PR["Contributor migration PR<br/>(GitHub metadata)"]
  PR --> MA["Maintainer approval<br/>EIP-712 signatures by<br/>registered approvers"]
  MA -->|release| EX["On-chain execution<br/>FundsReleased"]
  EX -->|triggerByParent| C["Project C commitment<br/>reacts automatically"]
```

**What is off-chain and what is on-chain.** Smart contracts do **not** watch
GitHub. The backend's event adapter receives signed webhooks (or simulated
events), checks the facts against the GitHub API, finds the affected projects
from the dependency graph and evaluates each commitment's WHEN/IF conditions.
Only then does the oracle key (which holds `TRIGGER_ROLE` and nothing else)
call `CommitmentRegistry.trigger`. Money is enforced on-chain: `EscrowManager`
releases a milestone only with EIP-712 signatures from the commitment's
registered approvers, and a child commitment can be started by anyone only
once its parent's milestone is paid (`triggerByParent`).

**Event provenance is never upgraded.** The journey API reports who confirmed
each event: `GITHUB_API` (api.github.com), `LOCAL_GITHUB_STANDIN` (every local
and test run), `ONCHAIN_SETTLEMENT` (chain reactions) or `NONE` (simulated and
manual events). Simulated events reach the chain only on a test chain with
`ALLOW_SIMULATED_ONCHAIN_TRIGGER=true` (refused in production and on mainnets),
stay UNVERIFIED, and still need approver signatures before any payment.

## PS-BLK-01 requirements → implementation

| # | Requirement | Implementation | Verified by | Status |
| --- | --- | --- | --- | --- |
| R1 | Ecosystem graph: Library A and two downstream projects | `dependencies`, `events/version-impact.ts` | `ps-blk-01-scenario.e2e-spec.ts` §2–4 | Done (local) |
| R2 | Project B WHEN/IF/THEN commitment | `commitments/commitment-rules.ts`; `CommitmentRegistry.registerWithMilestones` | scenario §6 | Done; WHEN/IF evaluated off-chain, THEN terms on-chain |
| R3 | Testnet funds deposited into escrow | `EscrowManager.deposit`, chain listener | scenario §7 | Done on local Hardhat; Amoy not deployed |
| R4 | Critical release in Library A (signed webhook or simulated) | `event-adapter`, `events.service.ts`, `chain-relayer.service.ts` | scenario §2–4, §8; `blockchain.e2e-spec.ts` "simulated events" | Done (local) |
| R5 | Event adapter notifies Project B | `events.service.ts` notifications; journey `notifications` | scenario "Journey view" | Done (API); demo UI pending |
| R6 | Per-condition WHEN/IF results | `ImpactSummary.evaluatedCommitments`; journey `conditionResults` | `journey-evidence.spec.ts`, scenario "Journey view" | Done (API); demo UI pending |
| R7 | Contributor submits the migration PR | `migrations` | scenario §9–10 | Done |
| R8 | Authorised maintainer approves | `approvals`, `release-signatures.service.ts`, on-chain approver check | scenario §11–13 (self, outsider, forged refused) | Done |
| R9 | Contract releases escrow | `EscrowManager.release`, relayer | scenario §14–16 | Done (local) |
| R10 | Second downstream commitment reacts automatically | `chain-reaction.service.ts`, `triggerByParent` | scenario §17–19 | Done (local), exactly once |
| R11 | Enforceable, duplicate-safe | contracts (80 tests), webhook dedupe, relayer in-flight checks | contract tests, e2e | Done |
| R12 | Pausing funding streams; succession processes | — | — | **Not implemented** (only `FUND_MIGRATION` actions exist) |

The step-by-step scenario, with negative paths: [docs/ps-blk-01-scenario.md](docs/ps-blk-01-scenario.md).

## What NEXORA is

NEXORA is an event-driven blockchain protocol that coordinates economic
commitments between open-source projects when upstream dependency events occur.

## The problem

Modern software is built on chains of open-source dependencies. When an
upstream project ships a breaking change, discloses a vulnerability or is
abandoned, every downstream project must migrate, usually unpaid and with no
agreement about who funds the work, who checks it, or how fast it must happen.
The cost lands on volunteer maintainers, migrations stall, and vulnerable
versions stay in production.

## How NEXORA solves it

| Need | What NEXORA does |
| --- | --- |
| Agree on funding **before** an incident | Sponsors write **WHEN / IF / THEN commitments**: *when* an upstream event of a given type and severity happens, *if* the dependency and conditions hold, *then* fund the downstream migration |
| Know who is exposed | A **dependency graph** and an explainable **Risk Radar** (five weighted factors with evidence) |
| Plan for incidents | A read-only **What-If Simulator** shows which projects and commitments an incident would hit, including chain reactions, and the funding gaps |
| Trust the trigger | Events are **verified against GitHub** (published release, advisory, archived repo) before the on-chain oracle triggers anything |
| Pay only for verified work | Downstream maintainers submit the migration PR as evidence; independent upstream maintainers approve with **EIP-712 signatures** checked on-chain |
| Pay fairly for long migrations | **Milestone escrow**: a reward split into 1–10 milestones, each with its own allocation, deadline and approval threshold, paid or refunded independently |
| Keep funds safe | ERC-20 **escrow contracts**: nobody, including NEXORA, can move funds without the approvers' signatures; unearned allocations return to the sponsor after the deadline |
| Propagate fixes | **Chain reactions**: a completed migration (or milestone) can automatically trigger the next commitment downstream |

## Status

Everything above is implemented and tested end to end against a **local
Hardhat chain**: PostgreSQL data model, REST API, web client with MetaMask
sign-in, Solidity contracts with milestone escrow, the chain listener (final
blocks only, idempotent), the GitHub verifying oracle and relayer, signed
GitHub webhooks, repository verification, the PS-BLK-01 Library A → Project B
→ Project C scenario and a read-only guided demo at `/demo`.

- **Not yet deployed to Polygon Amoy**; no Amoy transaction has been verified
  (see [docs/amoy-deployment.md](docs/amoy-deployment.md)). On-chain features
  are off unless `BLOCKCHAIN_ENABLED=true` (see
  [docs/blockchain-integration.md](docs/blockchain-integration.md)).
- **Not publicly deployed.** The Cloud Run deployment is prepared and tested
  as a local container only ([docs/cloud-run.md](docs/cloud-run.md)); there is
  no public URL yet.
- A pre-deployment security audit and its open risks are in
  [docs/security.md](docs/security.md).

## Quick start for reviewers

```bash
npm install && npm run install:all && npm run env:init
npm run db:deploy      # needs DATABASE_URL and JWT_SECRET in backend/.env
npm run dev            # http://localhost:5173
```

Sign in with MetaMask (a signature only, no gas), register two projects, add
a dependency, create a commitment in **Commitment Studio**, then explore the
**Dependency graph**, **Risk Radar** and **What-If Simulator**.

## Accessibility

The web client targets **WCAG 2.2 AA**. `npm --prefix frontend run e2e:a11y`
runs against the real app and backend (it creates its own test data through
the API) and fails on any violation:

- **axe-core** with the WCAG 2.0/2.1/2.2 A and AA rule sets: 25 screens and
  states — sign-in, dashboard, projects, project detail, dependency graph,
  commitments, Commitment Studio, commitment detail (milestones, escrow,
  audit trail), draft editor, risk radar, simulator, events, event detail,
  migrations, migration detail, maintainer review, executions, execution
  detail, notifications, 404, the guided demo (with and without a triggered
  commitment), the register dialog, a confirmation dialog and the account
  menu. Four of them are audited again at 200% zoom.
- **Keyboard, screen-reader and CSP checks** (40 in total): skip link moves focus
  to the main content; dialogs are named, take focus, never let Tab reach the
  page behind them, close on Escape and return focus to their opener; the
  account menu is a disclosure that closes on Escape and returns focus; form
  validation marks fields `aria-invalid`, ties the message with
  `aria-describedby`, exposes required fields and moves focus to the first
  error; server errors are announced as alerts; focus is visible on every
  focusable element of the busiest screen; against the production container,
  no screen triggers a Content-Security-Policy violation.
- **Graph alternative**: the dependency graph has a table of every edge with
  a "Details" button, and canvas nodes and edges can be selected with Tab and
  Enter.
- **200% zoom** (720×450 CSS pixels): no screen scrolls horizontally and the
  navigation opens from the keyboard.
- **Wallet transactions** are announced through one persistent live region
  per transaction (unit-tested in `TxStatus.test.tsx`); failures are alerts.
- Colour: text tokens meet 4.5:1 contrast; links in text are underlined;
  status is never shown by colour alone (always an icon or label).

Not covered by automation: real screen-reader runs (NVDA, VoiceOver) and
400% zoom (320 CSS pixels).

## Testing

| Suite | Count | Runs against |
| --- | --- | --- |
| Contracts (`blockchain/`) | 80 | Hardhat network: security negatives, replay, reentrancy, milestone accounting invariant |
| Backend unit | 112 | — |
| Backend e2e | 125 | Real PostgreSQL and real Hardhat nodes (no mocked chain) |
| Frontend unit/component | 73 | jsdom |
| Browser workflows (Playwright) | 12 + 18 + 10 steps | The real app; the on-chain flow and the PS-BLK-01 scenario on a local Hardhat chain |
| Accessibility (axe-core + keyboard) | 25 screens/states, 40 checks | The real app (and the production container) |
| Container smoke test | 15 checks (17 over HTTPS) | `scripts/cloud-run-smoke.sh` against the production image |

## Stack

| Area | Technology |
| --- | --- |
| Frontend | React 19, TypeScript, Vite 8, Tailwind CSS 4, React Router 7 |
| Backend | NestJS 12 (ESM), REST, Vitest |
| Database | PostgreSQL, Prisma 7 (`@prisma/adapter-pg`) |
| Blockchain | Solidity 0.8.28, OpenZeppelin Contracts 5, Hardhat 3 + Ignition, ethers v6, mocha/chai |
| Network | Local Hardhat (tested); Polygon Amoy (chain id 80002) is the target, not yet deployed |
| Web client | TanStack Query 5, React Flow (`@xyflow/react`), MetaMask (EIP-1193), Vitest + Testing Library |

## Repository layout

```
frontend/     React app            → frontend/README.md
backend/      NestJS API + Prisma  → backend/README.md
blockchain/   Hardhat project      → blockchain/README.md
docs/         architecture.md · environment.md · design-system.md
scripts/      init-env.mjs
```

Each package is self-contained (own `package.json`, lockfile, `.env.example`,
tests). The root `package.json` only orchestrates them.

## Prerequisites

- Node.js **22+** and npm 10+ (`.nvmrc` pins 22)
- PostgreSQL 14+ — only needed for database work; the API boots without it
- MetaMask (or another EIP-1193 browser wallet) to sign in to the web client
- Network access to `registry.npmjs.org` and, for Hardhat, `binaries.soliditylang.org`
  (the Solidity compiler is downloaded on first build)

## Setup

```bash
git clone <repository-url> nexora && cd nexora
npm install            # root tooling (concurrently)
npm run install:all    # frontend, backend (runs prisma generate), blockchain
npm run env:init       # create local .env files from the templates
```

### PostgreSQL

Create a database and user with your own credentials, then set `DATABASE_URL`
in `backend/.env`:

```
DATABASE_URL=postgresql://<user>:<password>@localhost:5432/<database>?schema=public
```

If you use Docker, one option is (choose your own password):

```bash
docker run --name nexora-postgres -e POSTGRES_USER=nexora -e POSTGRES_PASSWORD=<choose-a-password> -e POSTGRES_DB=nexora -p 5432:5432 -d postgres:16
```

Apply the migrations and check connectivity:

```bash
npm run db:deploy
```

Then start the API and open `http://localhost:4000/api/health`. Also set
`JWT_SECRET` in `backend/.env` — the API refuses to start without it.

For the backend e2e tests create a second, disposable database whose name
contains `test` and set `TEST_DATABASE_URL` (see `backend/README.md`).

## Running

```bash
npm run dev            # backend (http://localhost:4000/api) + frontend (http://localhost:5173)
npm run dev:frontend   # frontend only
npm run dev:backend    # backend only
npm run chain:node     # local Hardhat JSON-RPC node (http://127.0.0.1:8545)
```

The Vite dev server proxies `/api` to the backend. Open
**http://localhost:5173**: sign-in is only accepted from origins listed in the
backend's `CORS_ORIGINS`.

## Root scripts

| Script | Runs |
| --- | --- |
| `install:all` | `npm install` in each package |
| `env:init` | Copies `.env.example` templates to local env files (never overwrites) |
| `dev`, `dev:frontend`, `dev:backend` | Dev servers |
| `chain:node` | Hardhat node |
| `build` (`build:frontend`, `build:backend`, `build:contracts`) | Production builds / compile |
| `test` (`test:frontend`, `test:backend`, `test:contracts`) | Frontend unit/component, backend unit + e2e, Hardhat tests |
| `lint`, `typecheck` | Oxlint / TypeScript across packages |
| `db:generate`, `db:validate`, `db:migrate`, `db:deploy`, `db:studio` | Prisma commands (backend) |

## Environment variables

Documented in [docs/environment.md](docs/environment.md). Templates:
`frontend/.env.example`, `backend/.env.example`, `blockchain/.env.example`.
Local env files are git-ignored. Never commit credentials; use the Hardhat
keystore for private keys.

## Documentation

- [Architecture](docs/architecture.md) — packages, modules, core business flow
- [REST API](docs/api.md) — every endpoint with access rules
- [Data model](docs/data-model.md) — Prisma models and constraints
- [Environment](docs/environment.md) — every variable, per package
- [Design system](docs/design-system.md) — tokens, components, layout
- [PS-BLK-01 scenario](docs/ps-blk-01-scenario.md) — Library A → Project B → Project C on a local chain: each step, each negative path, how to run it
- [Guided demo](docs/guided-demo.md) — the read-only six-step walkthrough at `/demo`, where each value comes from, and how to reproduce it
- [GitHub event adapter](docs/event-adapter.md) — signed webhooks, simulated events, version-aware impact
- [Repository verification](docs/repository-verification.md) — exists / accessible / controlled, and the evidence for each
- [Blockchain integration](docs/blockchain-integration.md) — contract events, approval signatures, listener, oracle/relayer, wallet flows
- [Security](docs/security.md) — pre-deployment audit: findings, fixes, open risks
- [Cloud Run deployment](docs/cloud-run.md) — prepared, not deployed: architecture, Cloud SQL, Secret Manager, exact commands, migration job, cost estimate, risks
- [Polygon Amoy runbook](docs/amoy-deployment.md) — deployment, verification and the real testnet workflow (not yet executed)
