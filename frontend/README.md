# NEXORA — Frontend

React 19 + TypeScript + Vite 8 + Tailwind CSS 4, React Router 7,
TanStack Query 5 and React Flow (`@xyflow/react`) for the dependency graph.
Every screen reads and writes the NEXORA REST API; there is no mock data.

```bash
cp .env.example .env.local
npm install
npm run dev               # http://localhost:5173 (proxies /api to the backend)
```

Open the app at **http://localhost:5173** (not `127.0.0.1`): the backend only
accepts sign-in requests whose `Origin` is listed in its `CORS_ORIGINS`, and
writes that origin into the message the wallet signs.

| Script | Purpose |
| --- | --- |
| `dev` | Vite dev server |
| `build` | Type-check (`tsc -b`) and production build to `dist/` |
| `preview` | Serve the production build |
| `test` / `test:watch` | Vitest unit and component tests (jsdom) |
| `e2e` | Browser workflow check against a running stack (see below) |
| `lint` / `typecheck` | Oxlint, TypeScript |

## Sign-in

MetaMask (any EIP-1193 wallet) → `POST /auth/nonce` → `personal_sign` of the
server's EIP-4361-style message → `POST /auth/verify` → `GET /auth/me`.

- The access token is kept in `sessionStorage` for the current tab only and
  is sent as a Bearer header. It is cleared on sign-out, when it expires,
  when any request answers 401, and when the wallet account changes.
- The role shown in the UI is the one `/auth/me` returns. The client never
  sends or stores a role; management buttons are display hints only, and the
  API authorises every request.

## Screens

| Route | Screen |
| --- | --- |
| `/` | Dashboard (`GET /overview`, risk of your projects, your commitments, recent events and executions) |
| `/projects`, `/projects/:id` | Project registry: register, edit, archive, maintainers, dependencies |
| `/graph` | Dependency graph (React Flow): focus, direction, depth, risk, add/remove dependencies |
| `/commitments`, `/commitments/new`, `/commitments/:id[/edit]` | Commitment studio: WHEN / IF / THEN editor with server dry-run, lifecycle, funding, audit trail |
| `/risk` | Risk radar: backend score breakdown, incidents, dependency coverage |
| `/simulator` | What-if simulator (read-only server simulation) |
| `/events`, `/events/:id` | Event monitor: register (manual), process, retry, impact |
| `/migrations`, `/migrations/:id` | Migration workspace: tasks, PR submission, evidence |
| `/reviews` | Maintainer review queue (backend eligibility) |
| `/executions`, `/executions/:id` | Execution explorer: pending / submitted / confirmed settlements |
| `/notifications` | Notifications |

## Layout

```
src/
  main.tsx                 QueryClient → AuthProvider → Router
  index.css                design tokens (@theme)
  app/                     router (one lazy chunk per screen), navigation, RequireAuth
  components/ui/           design-system primitives and state components
  components/charts/       stat tiles, segmented bar, meters, risk score
  components/layout/       AppShell, Sidebar, TopBar
  features/<area>/         screens and their dialogs
  lib/api/                 typed client (ApiError, 401 handling), endpoint modules, query keys
  lib/auth/                wallet access, session storage, AuthProvider
  lib/chain/               WalletProvider, network switch, transactions, EIP-712 signing, ABIs
  components/chain/        transaction status and wallet controls
  test/                    Vitest setup and fetch stub
e2e/workflows.mjs          Playwright browser workflow check
e2e/onchain.mjs            Playwright on-chain workflow (Hardhat + backend + app)
```

## Browser workflow check

`npm run e2e` drives the real UI against a running backend and database with
two throwaway wallets (an injected EIP-1193 provider that signs with ethers).
It covers sign-in, project registration, dependencies, the graph, a
WHEN/IF/THEN commitment, dashboard, risk, a manual event, the simulator,
migration submission, review, the execution record and sign-out.

```bash
# backend running with CORS_ORIGINS=http://localhost:5173 on a disposable database
npm run dev
BASE_URL=http://localhost:5173 SCREENSHOT_DIR=/tmp/nexora-shots npm run e2e
```

It needs Playwright with Chromium available to Node. It writes records to
whichever database the backend uses, so point the backend at a disposable one.

## On-chain workflow check

`npm run e2e:chain` starts a Hardhat node, deploys the contracts, starts the
backend (listener and oracle enabled, a local stand-in for the GitHub API) and
the app, then drives the full flow in Chromium with a wallet that signs real
transactions: network switch, faucet, on-chain registration, activation,
approve + deposit, event verification and oracle trigger, EIP-712 approval,
release, and a duplicate/rejection check.

```bash
# after `npm run build` in backend/ and `npx hardhat compile` in blockchain/
E2E_DATABASE_URL=postgresql://<user>@localhost:5432/postgres npm run e2e:chain
```

It creates its own database (`nexora_e2e_<id>`) on that server and drops it
at the end.

Design tokens and component conventions:
[`../docs/design-system.md`](../docs/design-system.md).
