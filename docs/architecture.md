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

## Frontend screens

Routes are declared in `frontend/src/app/router.tsx` (one lazily loaded chunk
per screen) and navigation in `frontend/src/app/navigation.ts`. Every screen
reads and writes the REST API through the typed client in
`frontend/src/lib/api/`; see [frontend/README.md](../frontend/README.md).

| Screen | Route | Purpose |
| --- | --- | --- |
| Dashboard | `/` | Live registry figures from `GET /overview`, own risk and commitments |
| Project Registry | `/projects` | Register projects, maintainers, dependencies |
| Dependency Graph | `/graph` | Upstream/downstream graph (React Flow) with risk and coverage |
| Commitment Studio | `/commitments` | WHEN / IF / THEN commitments, lifecycle, funding records |
| Risk Radar | `/risk` | Backend risk score and its factors |
| What-if Simulator | `/simulator` | Read-only preview of an incident's impact and chain reaction |
| Event Monitor | `/events` | Manually registered upstream events and their processing |
| Migration Workspace | `/migrations` | Triggered tasks and migration PR evidence |
| Maintainer Review | `/reviews` | Approve or reject migrations the backend lets you review |
| Execution Explorer | `/executions` | Settlements: pending, submitted, confirmed |

Escrow funding is shown inside the commitment and execution screens; there is
no separate escrow screen until the contracts exist.

## Backend modules

Each lives in `backend/src/modules/<name>/` and is registered through
`FEATURE_MODULES` in `backend/src/modules/index.ts`. Since Phase 2 all except
Blockchain are implemented; see [api.md](api.md) and [data-model.md](data-model.md).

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
| Chain Reaction | Chain Reaction Engine and What-If incident simulator |
| Notifications | In-app notifications (added in Phase 2) |

Cross-cutting infrastructure (not feature modules):

- `ConfigModule` (global) — validated environment (`src/config/env.validation.ts`).
- Authentication — global `JwtAuthGuard` (every route unless `@Public()`) and
  `RolesGuard` (`@Roles('ADMIN')`); project-level authorisation through
  `ProjectAccessService` (OWNER / MAINTAINER).
- `AuditModule` (global) — `AuditService.record(tx, …)` inside each change's transaction.
- Validation — Zod schemas on `@Body/@Query/@Param` via Nest's `StandardSchemaValidationPipe`.
- Errors — `AppExceptionFilter` maps Prisma errors (unique → 409, missing → 404).
- `PrismaModule` (global) — `PrismaService` owns one `PrismaClient` using the
  `@prisma/adapter-pg` driver adapter.
- `HealthModule` — `GET /api/health`.

Conventions: one bounded context per module; other modules use only what a
module exports; persistence goes through `PrismaService`; all routes sit under
the `API_PREFIX` (`/api`).

## Blockchain contracts

| Contract | Responsibility |
| --- | --- |
| `CommitmentRegistry` | Commitments, linked project ids, approver set and lifecycle; on-chain chain reaction via parent commitments |
| `EscrowManager` | Custody of ERC-20 funds; release on an EIP-712 approver quorum, refund after cancellation or expiry |
| `MockERC20` | Test token for local and Amoy testing (refuses other chains) |

Implemented and tested in Phase 4, not yet deployed to Amoy. Events,
approvals and the backend listener contract are specified in
[blockchain-integration.md](blockchain-integration.md).

## Core business flow (Phase 2)

1. A maintainer registers a project from its GitHub URL and becomes OWNER.
2. Downstream maintainers declare dependencies on upstream projects (no cycles).
3. A sponsor creates a WHEN / IF / THEN commitment on a dependency and activates it.
4. An upstream maintainer registers an event (duplicates rejected by
   fingerprint) and processes it once: affected projects are found through the
   graph, and every ACTIVE commitment on that project is evaluated; eligible
   ones become TRIGGERED with a deadline.
5. A downstream maintainer submits the migration PR (GitHub metadata stored).
6. Authorised upstream/sponsor maintainers review it. At `requiredApprovals`
   the commitment is APPROVED and a PENDING execution is recorded.
7. *(Next phase)* The backend relayer submits the approvers' EIP-712
   signatures to `EscrowManager.release`. The chain listener then confirms
   the execution through `ExecutionsService.markSubmitted` and
   `markConfirmed`.
   The Chain Reaction Engine then emits MIGRATION_COMPLETED for the downstream
   project, triggering commitments of its own dependents.

Every status change goes through `CommitmentsService.transition` (state
machine + compare-and-set update + audit entry).

## Phase 1 scope

Implemented: tooling, configuration, design system, navigation shell, module
skeletons, health check (API + database), toolchain tests.
Phase 2 added the data model, REST API and business logic above. Phase 3 added
the web client with wallet sign-in and hardened authentication (bound sign-in
message, nonce expiry and replay protection, rate limiting, strict JWT
verification, origin checks). Still not implemented: contracts, on-chain
payment and confirmation, GitHub event ingestion, deployment.
Phase 4 added the contracts (`CommitmentRegistry`, `EscrowManager`,
`MockERC20`), their tests and checked deployment scripts; see
[blockchain-integration.md](blockchain-integration.md). Still not implemented:
the backend chain listener and relayer, wallet transactions in the web client,
GitHub event ingestion, and any public deployment.
