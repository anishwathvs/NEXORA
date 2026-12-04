# REST API

Base URL: `http://localhost:4000/api`. Every route except `GET /health`,
`POST /auth/nonce` and `POST /auth/verify` requires `Authorization: Bearer <token>`.

Conventions
- Bodies and queries are validated with Zod; violations return `400` with a
  `message` array (`"field: reason"`).
- Errors: `401` unauthenticated, `403` not authorised, `404` not found,
  `409` conflict (duplicates, invalid state transitions, concurrent changes).
- Lists accept `skip` (default 0) and `take` (1–100, default 25) and return
  `{ items, total, skip, take }`.
- Amounts are decimal strings (up to 18 decimals); block numbers are strings.
- `POST /auth/nonce` and `POST /auth/verify` are rate limited per client IP
  (`AUTH_RATE_LIMIT_PER_MINUTE`, default 20) and answer `429` beyond it.
- CORS allows only the exact origins in `CORS_ORIGINS`, methods
  `GET POST PATCH DELETE` and headers `Content-Type`, `Authorization`.

## Authentication & users

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| POST | `/auth/nonce` | public | `{ walletAddress }` → one-time `{ nonce, message, expiresAt, domain, chainId }`. The message follows EIP-4361 and is bound to `AUTH_DOMAIN`/`AUTH_URI`. At most 5 open challenges per wallet |
| POST | `/auth/verify` | public | `{ walletAddress, nonce, signature }` (EIP-191 signature of `message`) → `{ accessToken, tokenType, expiresAt, user }`. Unknown fields (e.g. `role`) → 400; a browser `Origin` not in `CORS_ORIGINS` → 403 |
| GET | `/auth/me` | user | Current user with maintainerships |
| GET / PATCH | `/users/me` | user | Profile (`displayName`, `githubUsername`, `email`) |
| GET | `/users/:id` | user | Public profile |
| PATCH | `/users/:id/role` | **ADMIN** | `{ role: USER \| ADMIN }` |

## Projects

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| POST | `/projects` | user | Register from `repositoryUrl` (`https://github.com/owner/repo`); caller becomes OWNER. Duplicate repo or `ecosystem`+`packageName` → 409 |
| GET | `/projects` | user | `search`, `ecosystem`, `status`, `mine=true` |
| GET | `/projects/:id` | user | Project, owner, maintainers, counts |
| PATCH | `/projects/:id` | maintainer | Update metadata / `payoutAddress` |
| DELETE | `/projects/:id` | owner | Archive; 409 while commitments are in progress |
| GET | `/projects/:id/maintainers` | user | |
| POST | `/projects/:id/maintainers` | owner | `{ userId }` or `{ walletAddress }` (user must have signed in) |
| DELETE | `/projects/:id/maintainers/:userId` | owner | Owner cannot be removed |
| GET | `/projects/:id/risk` | user | **Dependency Risk Radar** (see below) |

## Dependencies

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| POST | `/dependencies` | downstream maintainer | `{ upstreamProjectId, downstreamProjectId, versionRange?, dependencyType? }`; rejects self, duplicate and cyclic edges |
| GET | `/dependencies` | user | `projectId`, `direction=upstream\|downstream\|both` |
| GET | `/dependencies/graph` | user | React Flow data: `rootProjectId?`, `depth` (1–10), `direction` → `{ nodes, edges }` |
| GET | `/dependencies/:id` | user | |
| DELETE | `/dependencies/:id` | downstream maintainer | 409 if referenced by commitments |

## Commitments (WHEN / IF / THEN)

```json
{
  "title": "Fund app migration to core v2",
  "sponsorProjectId": "…", "upstreamProjectId": "…", "downstreamProjectId": "…",
  "trigger":    { "eventType": "BREAKING_CHANGE" },
  "conditions": { "minSeverity": "HIGH", "requireMajorVersionBump": true, "requiredApprovals": 2, "deadlineDays": 30, "requireFullFunding": false },
  "action":     { "type": "FUND_MIGRATION", "amount": "1000", "tokenSymbol": "USDC", "recipientAddress": "0x…" }
}
```

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| POST | `/commitments/validate` | user | Dry run → `{ valid, errors, warnings, dependencyId, summary }` |
| POST | `/commitments` | sponsor maintainer | Create as `DRAFT` (requires a direct dependency upstream→downstream) |
| GET | `/commitments` | user | `projectId`, `role=sponsor\|upstream\|downstream\|any`, `status`, `fundingStatus`, `mine=true` (commitments touching projects the caller maintains) |
| GET | `/commitments/:id` | user | With escrow records, migrations, approvals, executions and a rendered `summary` |
| PATCH | `/commitments/:id` | sponsor maintainer | `DRAFT` only |
| POST | `/commitments/:id/activate` | sponsor maintainer | `DRAFT → ACTIVE` |
| POST | `/commitments/:id/cancel` | sponsor maintainer | `DRAFT/ACTIVE → CANCELLED` |
| GET | `/commitments/:id/audit` | user | Audit trail |
| GET | `/commitments/:id/funding` | user | Confirmed, pending and gap |
| POST | `/commitments/expire-overdue` | **ADMIN** | Expire triggered commitments past their deadline |

State machine: `DRAFT → ACTIVE → TRIGGERED → MIGRATION_SUBMITTED → APPROVED →
EXECUTING → EXECUTED`; `MIGRATION_SUBMITTED → TRIGGERED` (changes requested /
rejected); `EXECUTING → APPROVED` (execution failed); `TRIGGERED /
MIGRATION_SUBMITTED → EXPIRED`; `DRAFT / ACTIVE → CANCELLED`.

## Events

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| POST | `/events` | maintainer of `projectId` | Register `RELEASE`, `BREAKING_CHANGE`, `SECURITY_ADVISORY`, `DEPRECATION` or `MAINTAINER_ABANDONMENT`; duplicates (same `externalId`, else `version`, else title) → 409 with `existingEventId`. `process: true` processes immediately |
| GET | `/events` | user | `projectId`, `type`, `status` |
| GET | `/events/:id` | user | With `impactSummary` and triggered commitments |
| POST | `/events/:id/process` | maintainer | Runs once: affected downstream projects (transitive), condition checks for every ACTIVE commitment, triggers eligible ones. Re-processing → 409 |

## Migration evidence & approvals

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| POST | `/commitments/:id/migrations` | downstream maintainer | `{ prUrl, title?, notes? }`; PR must be in the downstream repository; commitment must be `TRIGGERED` and within its deadline. Stores GitHub PR metadata (state, merged, head SHA, author, review counts) or `metadataStatus: UNAVAILABLE` |
| GET | `/migrations` | user | `commitmentId`, `projectId`, `reviewStatus`, `reviewable=true` (open submissions the caller may review), `mine=true` (submitted by the caller or for projects they maintain). Items include a commitment summary and approval count |
| GET | `/migrations/:id` | user | With approvals |
| POST | `/migrations/:id/refresh-metadata` | involved maintainer | Re-fetch PR metadata |
| POST | `/migrations/:id/approvals` | upstream or sponsor maintainer | `{ decision: APPROVE \| REQUEST_CHANGES \| REJECT, comment? }`. Not allowed: the submitter, downstream maintainers, admins without maintainership. Reaching `requiredApprovals` approves the commitment and creates a `PENDING` execution |
| GET | `/migrations/:id/approvals` | user | |
| GET | `/migrations/:id/approvals/eligibility` | user | `{ canReview, asProjectId, reason }` using the same rules as the POST |

## Escrow & executions

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| POST | `/escrow/deposits` | sponsor maintainer | Record a deposit `{ commitmentId, amount, txHash, fromAddress }` as `PENDING_CONFIRMATION` |
| GET | `/escrow` | user | `commitmentId`, `status` |
| GET | `/escrow/:id` | user | |
| GET | `/executions` | user | Execution history: `commitmentId`, `projectId`, `status` |
| GET | `/executions/:id` | user | With migration, approvals (with the approver's public identity) and chain-reaction events |

Escrow confirmation and execution submit/confirm/fail are **not** HTTP routes:
they are service hooks (`EscrowService.confirmRecord`,
`ExecutionsService.markSubmitted/markConfirmed/markFailed`) reserved for the
blockchain integration, so no client can claim an on-chain confirmation.

## Analysis

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| GET | `/overview` | user | Dashboard counts from stored records: projects, dependencies, commitments by status and funding status, events, executions, migrations by review status, escrow committed vs confirmed per token, unread notifications |
| GET | `/risk/projects?ids=a,b` | user | Batch Risk Radar (≤ 50 ids) → `{ items: [{ projectId, score, level, assessedAt }] }`, same scores as the single endpoint |
| GET | `/projects/:id/risk` | user | Score 0–100, level, and five factors (active incidents 35, commitment coverage 25, escrow funding 20, deadline pressure 10, dependency exposure 10), each with value, contribution, explanation and evidence IDs |
| POST | `/simulations/incidents` | user | What-If Simulator `{ projectId, eventType, severity, version?, previousVersion?, maxDepth?, includeCascade? }` → affected projects, eligible commitments by stage (incl. chain-reaction cascade), funding gaps per token. Runs in a `READ ONLY` transaction |

## Notifications & audit

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| GET | `/notifications` | user | Own notifications; `unreadOnly=true` |
| PATCH | `/notifications/:id/read` | owner | |
| POST | `/notifications/read-all` | user | |
| GET | `/audit` | user | `entityType`, `entityId` → audit trail |
