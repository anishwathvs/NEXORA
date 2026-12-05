# Data model (Phase 2)

Defined in `backend/prisma/schema.prisma`; migration
`backend/prisma/migrations/20261204120746_init_core_domain`.

```
User ─┬─< Maintainer >─ Project ─┬─< Dependency (upstream)   >─┐
      │                          └─< Dependency (downstream) >─┘ Project
      ├─< AuthNonce (by wallet)
      └─< Notification, AuditLog

Project ─< Commitment (sponsor / upstream / downstream) ─┬─< EscrowRecord
                         │                               ├─< MigrationPR ─< Approval
           Event >───────┘ triggeredByEvent              └─< Execution ─< Event (chain reaction)
```

| Model | Purpose | Key constraints |
| --- | --- | --- |
| `User` | Wallet-identified account, platform `role` (`USER`/`ADMIN`) | unique `walletAddress` (lower-case, CHECK format), unique `githubUsername`, `email` |
| `AuthNonce` | Single-use sign-in challenge | unique `nonce`; `usedAt`, `expiresAt` |
| `Project` | Open-source project registered by GitHub URL | unique `githubFullName`; unique (`ecosystem`, `packageName`); `status` ACTIVE/ARCHIVED; `webhookSecretVersion` (default 1) selects the derived GitHub webhook secret, increased by rotation |
| `Maintainer` | Project membership with `role` OWNER/MAINTAINER | unique (`projectId`, `userId`) |
| `Dependency` | Edge: downstream depends on upstream | unique (`upstream`, `downstream`); CHECK no self-edge; cycles rejected in the service |
| `Commitment` | WHEN (`triggerEventType`) / IF (`minSeverity`, `requireMajorVersionBump`, `requireFullFunding`, `requiredApprovals`, `deadlineDays`) / THEN (`actionType`, `amount`, `tokenSymbol`, recipient). `status`, `fundingStatus`, `fundedAmount`, lifecycle timestamps | FK to the `Dependency` it covers; CHECKs: amount > 0, approvals 1–10, deadline 1–365 days, upstream ≠ downstream |
| `EscrowRecord` | Deposit/release/refund ledger with `txHash`, `chainId`, status | unique `txHash`; CHECK amount > 0 |
| `Event` | Upstream event; `status` RECEIVED → PROCESSING → PROCESSED/FAILED; `impactSummary` JSON | unique `fingerprint` (duplicate rejection) |
| `MigrationPR` | GitHub PR evidence with metadata, `reviewStatus`, `metadataStatus` | unique (`commitmentId`, `prUrl`) |
| `Approval` | Reviewer decision and the project that authorised the reviewer | unique (`migrationPrId`, `approverId`) |
| `Milestone` | Payable part of a commitment (v2): `index` (0-based, the on-chain index), `title`, `amount`, `deadlineDays`, `requiredApprovals`, `status` PENDING → OPEN → RELEASED/EXPIRED, `deadlineAt`, `executionRef`, `releasedAt`, `expiredAt`. Released/refunded amounts are derived from CONFIRMED escrow records, not stored | unique (`commitmentId`, `index`); 1–10 per commitment; allocations sum to the commitment amount (service and on-chain check) |
| `Execution` | Settlement record PENDING → SUBMITTED → CONFIRMED/FAILED, for one `milestoneIndex` | unique `txHash`; partial unique index: one non-failed execution per commitment and milestone |
| `Notification` | In-app notification per user | index (`userId`, `readAt`, `createdAt`) |
| `AuditLog` | Append-only record of every state change (actor, action, entity, metadata) | index (`entityType`, `entityId`, `createdAt`) |

v2 adds `milestoneIndex` to `EscrowRecord` (RELEASE/REFUND of a milestone;
null for deposits and cancellation refunds), `MigrationPR`, `Execution`,
`ReleaseSignature` and `ChainTransaction`, and
`Commitment.onchainParentMilestone`. Migration
`20261204201811_milestone_escrow_v2` backfills one "Full migration" milestone
per existing commitment with a status mapped from the commitment status
(DRAFT/ACTIVE/CANCELLED → PENDING, TRIGGERED…EXECUTING → OPEN,
EXECUTED → RELEASED, EXPIRED → EXPIRED).

Amounts are `Decimal(38, 18)`. Deletion is restricted wherever history would be
lost (projects are archived, not deleted).
