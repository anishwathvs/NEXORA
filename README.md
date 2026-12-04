# NEXORA

NEXORA is an event-driven blockchain protocol that coordinates economic
commitments between open-source projects when upstream dependency events occur.

> **Status: Phase 5 — blockchain integration.** The PostgreSQL data model,
> authenticated REST API, core business logic, the web client with MetaMask
> sign-in, and the Solidity contracts (`CommitmentRegistry`, `EscrowManager`,
> `MockERC20`) are implemented and tested. The backend reads contract events
> from final blocks, confirms deposits and releases, verifies GitHub events
> before its oracle triggers on-chain, and relays chain reactions and
> signature-checked releases; the app connects a wallet to register, fund,
> approve (EIP-712) and release. All of this is verified end to end against a
> **local Hardhat chain only**: nothing is deployed to Polygon Amoy and no Amoy
> transaction has been verified yet. On-chain features are off unless
> `BLOCKCHAIN_ENABLED=true` (see
> [docs/blockchain-integration.md](docs/blockchain-integration.md)).

## Stack

| Area | Technology |
| --- | --- |
| Frontend | React 19, TypeScript, Vite 8, Tailwind CSS 4, React Router 7 |
| Backend | NestJS 12 (ESM), REST, Vitest |
| Database | PostgreSQL, Prisma 7 (`@prisma/adapter-pg`) |
| Blockchain | Solidity 0.8.28, OpenZeppelin Contracts 5, Hardhat 3 + Ignition, ethers v6, mocha/chai |
| Network | Polygon Amoy (chain id 80002) |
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
- [Blockchain integration](docs/blockchain-integration.md) — contract events, approval signatures, listener, oracle/relayer, wallet flows
- [Cloud Run deployment](docs/cloud-run.md) — single container (app + API), Secret Manager, one command
- [Polygon Amoy runbook](docs/amoy-deployment.md) — deployment, verification and the real testnet workflow (not yet executed)
