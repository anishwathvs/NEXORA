# NEXORA Architecture

NEXORA is an event-driven protocol that coordinates economic commitments between
open-source projects when upstream dependency events occur (a release, a
breaking change, a security advisory). Downstream projects commit funds in
escrow; when the triggering event happens, migration work is tracked, reviewed
by maintainers and settled on-chain.

## Repository layout

```
nexora/
├── frontend/     React + TypeScript + Vite + Tailwind (UI)
├── backend/      NestJS REST API + Prisma/PostgreSQL (off-chain state, integrations)
├── blockchain/   Solidity contracts + Hardhat 3 (on-chain state, Polygon Amoy)
├── docs/         Architecture, environment and design-system documentation
└── scripts/      Repository tooling (env bootstrap)
```

The three packages are independent: each has its own `package.json`,
lockfile, `node_modules`, `.env.example` and test suite. They communicate only
through explicit interfaces:

```
 Browser ──HTTP /api──► Backend (NestJS) ──Prisma──► PostgreSQL
    │                        │
    │ MetaMask (ethers)      │ ethers JSON-RPC
    ▼                        ▼
             Polygon Amoy (CommitmentRegistry, EscrowManager)
```

## Frontend modules

Registered in `frontend/src/app/modules.ts`; routes and navigation are generated
from that list. All except the Dashboard are placeholders in Phase 1.

| Module | Route | Purpose |
| --- | --- | --- |
| Dashboard | `/` | System status, overview |
| Project Registry | `/projects` | Register projects, repos, maintainers, wallets |
| Dependency Graph | `/dependency-graph` | Upstream/downstream graph (React Flow) |
| Commitment Studio | `/commitments` | Author event-triggered commitments |
| Escrow Manager | `/escrow` | Fund / release escrow |
| Event Monitor | `/events` | Ingested upstream events |
| Migration Workspace | `/migrations` | Downstream migration work items |
| Maintainer Review | `/reviews` | Approve completed migrations |
| Execution Explorer | `/executions` | Executions and on-chain transactions |
| Incident Simulator | `/simulator` | Preview an incident's chain reaction |

## Backend modules

Each lives in `backend/src/modules/<name>/` and is registered through
`FEATURE_MODULES` in `backend/src/modules/index.ts`. In Phase 1 they are empty
`@Module` shells.

| Module | Responsibility |
| --- | --- |
| Authentication | Wallet (MetaMask / SIWE) sign-in, sessions |
| Users | Accounts linked to wallets and GitHub identities |
| Projects | Project registry |
| Dependencies | Dependency relationships |
| Commitments | Commitment lifecycle |
| Escrow | Off-chain view of EscrowManager funds |
| Events | Upstream event ingestion |
| GitHub Integration | Webhooks and GitHub API |
| Migrations | Migration work items |
| Approvals | Maintainer approvals |
| Executions | Settlement records ↔ transactions |
| Blockchain | Ethers provider and contract bindings |
| Chain Reaction | Propagating an event through the dependency graph |

Cross-cutting infrastructure (not feature modules):

- `ConfigModule` (global) — validated environment (`src/config/env.validation.ts`).
- `PrismaModule` (global) — `PrismaService` owns one `PrismaClient` using the
  `@prisma/adapter-pg` driver adapter.
- `HealthModule` — `GET /api/health`.

Conventions: one bounded context per module; other modules use only what a
module exports; persistence goes through `PrismaService`; all routes sit under
the `API_PREFIX` (`/api`).

## Blockchain contracts

| Contract | Responsibility |
| --- | --- |
| `CommitmentRegistry` | Source of truth for commitments and their activation events |
| `EscrowManager` | Custody of ERC-20 funds, release/refund on approved execution |
| `MockERC20` | Test token for local and Amoy testing |

None are implemented or deployed in Phase 1.

## Phase 1 scope

Implemented: tooling, configuration, design system, navigation shell, module
skeletons, health check (API + database), toolchain tests.
Not implemented: any domain feature, data model, contract, wallet connection or
deployment.
