# Guided demo: the Chain of Consequences in six steps

`/demo` (sidebar: **Overview → Guided demo**) walks a judge or a new user
through one recorded run of the PS-BLK-01 scenario: Library A ships a breaking
release, Project B's escrowed commitment pays for its migration, and that
confirmed payment sets off Project C's commitment.

## What it shows, and where each value comes from

The page is a view over records NEXORA already holds. It uses the journey
endpoint (`GET /commitments/:id/journey`) plus the read endpoints the app
already has. It has no data of its own and no fallback sample data.

| Step | Shows | Source |
| --- | --- | --- |
| 1. Register projects | Library A, Project B, Project C; their GitHub repositories; the dependency ranges NEXORA evaluated; whether GitHub's API found each repository and whether control was proved | journey (`event.impact`), `GET /projects/:id` |
| 2. Write a commitment | B's WHEN / IF / THEN terms, approval threshold, deadline and milestone allocation | journey, `GET /commitments/:id` |
| 3. Lock it in escrow | Deposited / released / refunded / held, token and token address, escrow contract address, network, the full hash of every confirmed deposit | journey (`funding`, `escrowRecords`), `GET /chain/config` |
| 4. An upstream event lands | Release title, previous and new version, how it arrived, verification status and detail, affected and unaffected projects | journey (`root`) |
| 5. Migrate and get approved | PR URL; "merged" only when GitHub's answer was stored; on-chain approver set; approvals against the threshold; whether each approval carries an EIP-712 release signature | journey (`migrations`, `onchain.approvers`) |
| 6. Money moves, chain reacts | Released amount and milestone, recipient, full release transaction hash, block and confirmation time, earlier failed attempts, the reaction event, C's commitment, status and `triggerByParent` transaction | journey (`executions`, `reactions`, `transactions`) |

The escrow contract address is shown only when the commitment's chain is the
chain the server is configured for. Otherwise the page says so and shows no
address.

## Honesty rules the page follows

- **A step is "Recorded" only when the records prove it.** For example,
  Step 3 needs a confirmed deposit. Step 6 needs a CONFIRMED execution with
  a transaction hash, plus C's confirmed trigger. Otherwise a step is
  "Partly recorded" or "Not reached yet", and the page says what is missing.
  The rules live in `frontend/src/features/demo/demoModel.ts` and are
  unit-tested.
- **Provenance labels come from the server**, never from the page:

  | Label | Meaning |
  | --- | --- |
  | GitHub-verified | Confirmed against GitHub's API |
  | GitHub · not verified yet | Claims to come from GitHub, not yet confirmed |
  | Manual entry | Entered by a person |
  | Simulated (demo) | A demonstration event, not a real release |
  | Chain reaction | Created from a release confirmed on-chain |
  | On-chain | Read from final contract logs |

- **Network labels** are "Local Hardhat · chain 31337" or "Polygon Amoy · chain
  80002", read from the commitment's recorded chain id. Nothing in this
  repository has been deployed to Polygon Amoy. A local run therefore never
  shows that label.
- **Transaction hashes are shown in full** and are the hashes NEXORA recorded.
  The browser test reads each one back from the chain and checks that it is
  a successful transaction to the right contract.
- **Read-only.** The page sends no transactions, asks for no signatures, and
  has no deposit, approve, release or retry buttons. It only issues GET
  requests; a unit test checks this. A notice at the top links to the real
  workflows: Commitment studio, Migration workspace, Maintainer review and
  Execution explorer.

## Reproducing the demonstration

Prerequisites:

- Node 22+ and a PostgreSQL server the run may create a scratch database on.
- The contracts compiled: `cd blockchain && npx hardhat compile`.
- The backend built: `cd backend && npm run build`.
- Frontend dependencies installed: `cd frontend && npm ci`.

### Run and check it automatically

The scenario script:

1. Starts a local Hardhat node with the contracts deployed, the backend (with
   listener, oracle and relayer), a local GitHub stand-in and the web app.
2. Performs the whole scenario with real wallet transactions.
3. Checks `/journey` and `/demo` in Chromium.

```bash
cd frontend
E2E_DATABASE_URL=postgresql://USER@HOST:PORT/postgres node e2e/scenario.mjs
```

Expected result: `10/10 steps passed`. The guided-demo checks assert that:

- each of the six steps is "Recorded" and contains that run's values;
- the deposit, release and `triggerByParent` hashes are the hashes read back
  from the chain;
- the escrow and token addresses and the PR URL are shown;
- Library A's maintainer is the approver;
- the page never mentions Polygon Amoy and offers no financial action;
- the stepper moves keyboard focus to the chosen step;
- there is no horizontal scrolling at 390 px;
- axe finds no WCAG 2.2 A/AA violations.

Screenshots are written to `frontend/e2e/screenshots/scenario/`, which git
ignores: `demo.png`, `demo-mobile.png` and one `demo-step-N-*.png` per step.
Set `E2E_DSF=2` for high-resolution screenshots.

### Browse it yourself

```bash
cd frontend
KEEP_RUNNING=1 E2E_DATABASE_URL=postgresql://USER@HOST:PORT/postgres node e2e/scenario.mjs
```

After the checks pass, the stack stays up and the script prints the URL:
`http://localhost:5175/demo?commitment=<C's commitment id>`.

1. Point a browser wallet at the local chain: RPC `http://127.0.0.1:8550`,
   chain id 31337.
2. Sign in with any account derived from Hardhat's public development
   mnemonic. These accounts hold only local test funds; never use them on a
   real network.
3. Press Ctrl+C to stop everything. This also drops the scratch database.

Ports can be changed with `E2E_CHAIN_PORT`, `E2E_API_PORT`, `E2E_WEB_PORT` and
`E2E_GITHUB_PORT`.

### On any other deployment

Open `/demo`. The page picks the first commitment that a parent payment or an
event set off. If there are several, choose one with the **Recorded journey**
selector, or link to `/demo?commitment=<id>`. With no recorded journey, the
page says so and points to the workflows; it does not show sample data.

## Limits

- GitHub answers in the scripted run come from a local stand-in. NEXORA's
  real verification and PR-metadata code runs against them, but they say
  nothing about a real repository. See
  [ps-blk-01-scenario.md](ps-blk-01-scenario.md#what-is-not-proven-here).
- The pictures on the step cards are decorative SVGs, hidden from screen
  readers. Every fact is in the page's HTML.
