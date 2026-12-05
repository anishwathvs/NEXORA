# REST API

Base URL: `http://localhost:4000/api`. Every route except the health routes,
`POST /auth/nonce`, `POST /auth/verify` and the signed `POST /webhooks/github`
requires `Authorization: Bearer <token>`.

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

## Health

| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| GET | `/health` | public | Always 200: `status` `ok` or `degraded`, uptime, `database { configured, reachable }` (no host names in production) |
| GET | `/health/live` | public | Liveness: 200 while the process answers; never touches the database |
| GET | `/health/ready` | public | Readiness: 200 when PostgreSQL answers, else 503 (`Database not configured` / `Database unreachable`). Cloud Run's startup probe uses it |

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
| POST | `/projects` | user | Register from `repositoryUrl` (`https://github.com/owner/repo`); caller becomes OWNER. The repository is looked up on GitHub first (see [repository verification](repository-verification.md)): `repositoryStatus` FOUND / NOT_FOUND / UNAVAILABLE. Duplicate repo (by name or GitHub id) or `ecosystem`+`packageName` → 409; renamed repository → 409 naming the current name; with `GITHUB_REQUIRE_REPOSITORY=true`, NOT_FOUND → 400 and UNAVAILABLE → 503 |
| GET | `/projects` | user | `search`, `ecosystem`, `status`, `mine=true` |
| GET | `/projects/:id` | user | Project, owner, maintainers, counts |
| PATCH | `/projects/:id` | maintainer | Update metadata / `payoutAddress` |
| DELETE | `/projects/:id` | owner | Archive; 409 while commitments are in progress |
| GET | `/projects/:id/repository` | maintainer | Repository and ownership evidence, plus the `.nexora-verify` instructions |
| POST | `/projects/:id/repository/check` | maintainer | Look the repository up on GitHub again; 409 if it was renamed or recreated (different GitHub id) |
| POST | `/projects/:id/ownership/verify` | maintainer | Verify control from `.nexora-verify` on the default branch (must contain `nexora-project=<projectId>`); 400 missing/wrong file, 503 GitHub unavailable |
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
| POST | `/commitments` | sponsor maintainer | Create as `DRAFT` (requires a direct dependency upstream→downstream). Optional `milestones: [{ title, amount, deadlineDays, requiredApprovals }]` (1–10; allocations must sum to `action.amount`; `deadlineDays`/`requiredApprovals` must equal the longest deadline / highest threshold). Without it, one milestone mirrors the terms |
| GET | `/commitments` | user | `projectId`, `role=sponsor\|upstream\|downstream\|any`, `status`, `fundingStatus`, `mine=true` (commitments touching projects the caller maintains) |
| GET | `/commitments/:id` | user | With escrow records, migrations, approvals, executions, `milestones` (with `releasedAmount`, `refundedAmount`, `remainingAmount` from confirmed records) and a rendered `summary`. List items include milestone summaries |
| PATCH | `/commitments/:id` | sponsor maintainer | `DRAFT` only |
| POST | `/commitments/:id/activate` | sponsor maintainer | `DRAFT → ACTIVE` |
| POST | `/commitments/:id/cancel` | sponsor maintainer | `DRAFT/ACTIVE → CANCELLED` |
| GET | `/commitments/:id/audit` | user | Audit trail |
| GET | `/commitments/:id/funding` | user | Confirmed, pending and gap (what pending/open milestones still need), plus `balances`: deposited, released, refunded, held, locked, unlocked, pending, `invariantHolds`, per-milestone accounting |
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
| POST | `/events/:id/process` | maintainer | Runs once: affected downstream projects (transitive, version-aware), condition checks for every ACTIVE commitment, triggers eligible ones. Re-processing → 409 |

`source` is `MANUAL` (a maintainer vouches for it), `GITHUB` (verified with
the GitHub API before it can settle on-chain), `SIMULATED` (a labelled
demonstration event: never verified, never settles on-chain automatically) or
`CHAIN_REACTION` (system). Security advisories may carry `affectedRange`, the
vulnerable versions.

`impactSummary.affectedProjects` and `impactSummary.unaffectedProjects` list
every dependent with `verdict` (`AFFECTED`, `UNAFFECTED`, `UNKNOWN` = assumed
affected), the `reason`, the declared `versionRange` (direct dependents) or
`viaProjectId` (transitive). A commitment whose downstream project is not
affected fails the `versionImpact` check and is not triggered. Rules:
`docs/event-adapter.md`.

## GitHub event adapter

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| POST | `/webhooks/github` | public, **signed** | GitHub webhook receiver (`release`, `repository_advisory`, `ping`). Requires `X-Hub-Signature-256` made with the repository's project secret, `X-GitHub-Event`, `X-GitHub-Delivery` and JSON. 202 `{ status: processed\|ignored\|duplicate\|pong, eventId, detail }`; 401 bad/missing signature or repository not registered (the same answer for both); 400 malformed; 409 delivery id reused with another body; 415 not JSON; 503 webhooks not configured; 500 processing failed (stored as FAILED, retried on redelivery) |
| GET | `/projects/:id/webhook` | maintainer | Payload path, content type, events, the project's webhook secret (`secret`, `secretVersion`) and the last 20 deliveries |
| POST | `/projects/:id/webhook/rotate-secret` | maintainer | Issues a new webhook secret for this project; the previous one is rejected from then on. 200 with the same body as GET; 503 webhooks not configured |

## Migration evidence & approvals

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| POST | `/commitments/:id/migrations` | downstream maintainer | `{ prUrl, title?, notes?, milestoneIndex? }` (default: the first OPEN milestone; the milestone must be OPEN and within its deadline, 409 once past it); PR must be in the downstream repository; commitment must be `TRIGGERED` and within its deadline. Stores GitHub PR metadata (state, merged, head SHA, author, review counts) or `metadataStatus: UNAVAILABLE` |
| GET | `/migrations` | user | `commitmentId`, `projectId`, `reviewStatus`, `reviewable=true` (open submissions the caller may review), `mine=true` (submitted by the caller or for projects they maintain). Items include a commitment summary and approval count |
| GET | `/migrations/:id` | user | With approvals |
| POST | `/migrations/:id/refresh-metadata` | involved maintainer | Re-fetch PR metadata |
| POST | `/migrations/:id/approvals` | upstream or sponsor maintainer | `{ decision: APPROVE \| REQUEST_CHANGES \| REJECT, comment? }`. Not allowed: the submitter, downstream maintainers, admins without maintainership. Reaching the milestone's `requiredApprovals` approves the commitment and creates a `PENDING` execution for that milestone and its allocation |
| GET | `/migrations/:id/approvals` | user | |
| GET | `/migrations/:id/approvals/eligibility` | user | `{ canReview, asProjectId, reason, requiresReleaseSignature }` using the same rules as the POST |

For a commitment registered on-chain, `APPROVE` also requires
`releaseSignature`: the reviewer's EIP-712 `ReleaseApproval` signature, from a
wallet registered as an on-chain approver. Only signed approvals count towards
the quorum. Other decisions delete the reviewer's stored signature.

## Escrow & executions

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| POST | `/escrow/deposits` | sponsor maintainer | Record a deposit `{ commitmentId, amount, txHash, fromAddress }` as `PENDING_CONFIRMATION` |
| GET | `/escrow` | user | `commitmentId`, `status` |
| GET | `/escrow/:id` | user | |
| GET | `/executions` | user | Execution history: `commitmentId`, `projectId`, `status` |
| GET | `/executions/:id` | user | With migration, approvals (with the approver's public identity) and chain-reaction events |
| POST | `/executions/:id/retry` | upstream/sponsor maintainer, admin | New release attempt after a FAILED execution (its release transaction reverted, nothing was paid). 409 unless the commitment is APPROVED, the milestone OPEN and no other execution of that milestone is pending, submitted or confirmed; the failed row is kept |
| GET | `/commitments/:id/journey` | user | The chain of consequences the commitment belongs to: the root upstream event (with `provenance`: GITHUB_VERIFIED, GITHUB_UNVERIFIED, GITHUB_VERIFICATION_FAILED, MANUAL, SIMULATED, CHAIN_REACTION), its impact, each triggered commitment with network, funding balances, milestones, PRs, approvals, executions, transactions, and the reaction events their payments caused. Read-only, from stored records |

Escrow confirmation and execution submit/confirm/fail are **not** HTTP routes:
they are driven only by the chain listener and relayer
(`EscrowService.confirmRecord`/`createConfirmedFromChain`,
`ExecutionsService.markSubmitted/markConfirmed/markFailed`), so no client can
claim an on-chain confirmation. A deposit recorded through the API stays
`PENDING_CONFIRMATION` until its `Deposited` log is final, and becomes
`FAILED` if its transaction reverted or deposited elsewhere.

## Chain

Available when `BLOCKCHAIN_ENABLED=true`. Otherwise `config` reports
`enabled: false`; endpoints that need the chain answer 409 (disabled) or 503
(RPC unreachable or the network checks failed), with the reason.

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| GET | `/chain/config` | public | Chain id and name, contract and test-token addresses, EIP-712 domain, finality, public RPC/explorer, faucet availability. No secrets |
| GET | `/chain/status` | user | Network check result, listener cursor, processed-log counts, recent rejections, open backend transactions |
| POST | `/chain/status/verify` | admin | Re-run the network, code and role checks |
| POST | `/chain/faucet` | user | Mint test tokens to the caller's wallet (test chains; one per cooldown, 429 otherwise) → `{ txHash, … }` |
| GET | `/chain/commitments/:id/registration` | user | Registration parameters plus `blockers`: `function` (`register` or `registerWithMilestones`), `params`, `milestones` (base units), `parentMilestone`, parent candidates with their milestones; `parentCommitmentId` and `parentMilestone` optional |
| GET | `/chain/commitments/:id/activity` | user | On-chain link and status, processed logs and backend transactions |
| GET | `/chain/migrations/:id/release-approval` | user | EIP-712 typed data to sign, whether the caller is a registered approver, and when they signed |
| POST | `/chain/migrations/:id/release-signature` | reviewer who approved | `{ signature }` for an approval given without one |
| GET | `/chain/executions/:id/release-package` | user | Collected signatures and the ready-to-send `release(id, milestoneIndex, …)` call, or `blockers` (milestone not open, escrow below its allocation, quorum not reached) |
| POST | `/chain/events/:id/verify` | user | Check the event's facts against GitHub (or the chain) → `{ status, detail }` |

## Analysis

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| GET | `/overview` | user | Dashboard counts from stored records: projects, dependencies, commitments by status and funding status, events, executions, migrations by review status, escrow per token (committed, confirmed held, and released, refunded, locked, pending from confirmed/pending records), unread notifications |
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
