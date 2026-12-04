# Blockchain integration

How the NEXORA backend must read and drive the contracts in `blockchain/`.
The contracts are implemented and tested. The backend listener and relayer
described here are **not implemented yet**: `backend/src/modules/blockchain`
is still a stub. This document is their specification.

ABIs and event topics: `blockchain/abi/` (`npm --prefix blockchain run abi`
regenerates them; `abi:check` fails when they drift from the contracts).
`abi/events.json` lists every event with its signature, `topic0` and
parameters.

## Contracts

| Contract | Role |
| --- | --- |
| `CommitmentRegistry` | Commitments, their projects, approver set, quorum and lifecycle status |
| `EscrowManager` | ERC-20 escrow per commitment: deposits, signature-backed release, refunds |
| `MockERC20` | Test token. Deployable only on chain 31337/1337 (local) and 80002 (Amoy) |

On-chain lifecycle (registry `Status` enum, numeric value in brackets):

```
Registered[1] ──activate──► Active[2] ──trigger──► Triggered[3] ──release──► Executed[4]
     │                         │                       │
     └──cancel─────────────────┴──► Cancelled[5]       └──window elapsed──► Expired[6]
```

## Trust model

| Fact | Proven by | Who can cause it |
| --- | --- | --- |
| Commitment ownership | `msg.sender` at `register` | The sponsor wallet; activate/cancel are owner-only |
| Escrow funded | Tokens actually received by `EscrowManager` (balance-checked) | Only the commitment owner can deposit |
| Migration approved for payout | EIP-712 `ReleaseApproval` signatures from a quorum of the commitment's approvers, verified on-chain (ECDSA or ERC-1271) | Approver wallets; anyone may submit the signatures |
| Commitment executed | `EscrowManager.release` succeeding | Only the EscrowManager bound once to the registry |
| Commitment triggered | `trigger` by owner or `TRIGGER_ROLE`; or `triggerByParent` after the parent executed | Owner, NEXORA event oracle, anyone (chain reaction) |
| Expired / refunded | Block time past `expiresAt` | Anyone can expire; refunds go only to the owner |

No function lets anyone mark escrow funded or an execution confirmed.
The backend's off-chain `Approval` rows are **not** proof for the contracts;
the signatures are. The event oracle can only start a settlement window; it
cannot move funds.

## Identifier encoding

Every off-chain UUID (commitment, project, event, migration PR) is passed as
`bytes32`: the 16 UUID bytes, left-aligned, zero-padded.

```ts
const uuidToBytes32 = (uuid: string) => `0x${uuid.replace(/-/g, '')}${'0'.repeat(32)}`;
const bytes32ToUuid = (b: string) =>
  b.slice(2, 34).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
```

| On-chain field | Off-chain record |
| --- | --- |
| `offchainId` | `Commitment.id` |
| `sponsorProjectId`, `upstreamProjectId`, `downstreamProjectId` | `Project.id` |
| `triggerRef` (oracle/owner trigger) | `Event.id` |
| `migrationRef` / `executionRef` | `MigrationPR.id` |

On-chain commitment ids are sequential `uint256` values from 1. They are not
UUIDs. Amounts are token base units (`amount × 10^decimals`); the database
stores human units in `Decimal(38,18)`.

## Events and required listener behaviour

General rules for the listener:
- Accept logs only from the configured `CommitmentRegistry` and
  `EscrowManager` addresses on chain `CHAIN_ID` (80002).
- Process a block only once it is final. On Polygon use the `finalized` block
  tag, or wait for a reorg-safe depth.
- Process logs idempotently, keyed by `(txHash, logIndex)`.
- Every state change goes through the existing service hooks, which are
  transactional, audited and not exposed over HTTP.

### CommitmentRegistry

| Event | Parameters | Listener action |
| --- | --- | --- |
| `CommitmentRegistered` | `commitmentId` (indexed uint256), `offchainId` (indexed bytes32), `owner` (indexed address), `token`, `recipient`, `amount` (uint256, base units) | Link on-chain id → `Commitment` **only after verifying the terms** (see below). If anything differs, do not link; record a discrepancy. |
| `CommitmentProjectsLinked` | `commitmentId` (indexed), `sponsorProjectId`, `upstreamProjectId`, `downstreamProjectId` (bytes32), `parentId` (uint256, 0 = none) | Part of the verification. `parentId` must be the linked on-chain id of a commitment whose downstream is this commitment's upstream. |
| `CommitmentApprovalRulesSet` | `commitmentId` (indexed), `approvers` (address[]), `requiredApprovals` (uint8), `settlementWindow` (uint64, seconds) | Part of the verification (see below). |
| `CommitmentActivated` | `commitmentId` (indexed), `by` (indexed) | Reconcile: the off-chain commitment should be `ACTIVE`. |
| `CommitmentTriggered` | `commitmentId` (indexed), `triggerRef` (indexed bytes32), `source` (uint8: 0 Owner, 1 Oracle, 2 ParentExecuted), `by`, `expiresAt` (uint64) | Store `expiresAt`. `Oracle`: confirmation of the backend's own trigger. `Owner`: reconcile with the off-chain `TRIGGERED` state. `ParentExecuted`: on-chain counterpart of the Chain Reaction Engine; `triggerRef` is the parent's `MigrationPR.id`. |
| `CommitmentExecuted` | `commitmentId` (indexed), `executionRef` (indexed bytes32 = `MigrationPR.id`), `executedAt` | Always in the same transaction as `FundsReleased`; handled there. |
| `CommitmentCancelled` | `commitmentId` (indexed), `by` (indexed) | Reconcile: commitment `CANCELLED`. |
| `CommitmentExpired` | `commitmentId` (indexed), `by` (indexed) | Reconcile: commitment `EXPIRED`. |
| `EscrowManagerBound`, `Paused`, `Unpaused`, `RoleGranted`, `RoleRevoked`, `RoleAdminChanged` | | Operational. Alert on `Paused` and on any role change. |

**Registration verification.** Before linking, all of the following must
hold. On any mismatch, ignore the registration.
- `owner` is the wallet of a maintainer of `sponsorProjectId`.
- Project ids, `token` and `amount` (converted with the token's decimals)
  equal the off-chain commitment's.
- `recipient` equals `recipientAddress ?? downstream.payoutAddress`.
- `requiredApprovals` equals the off-chain value.
- `settlementWindow` equals `deadlineDays × 86400`.
- Every approver is the wallet of an upstream or sponsor maintainer who does
  not maintain the downstream project. This is the same rule as
  `authorizeReviewer`.

Anyone can register a commitment with any `offchainId` under their own wallet.
That is harmless only because the backend links nothing it has not verified.

### EscrowManager

| Event | Parameters | Listener action |
| --- | --- | --- |
| `Deposited` | `commitmentId` (indexed), `from` (indexed), `token` (indexed), `amount`, `totalDeposited`, `heldBalance` (base units) | Find the `EscrowRecord` (DEPOSIT) with this `txHash`. If it is `PENDING_CONFIRMATION` and the amount matches, call `EscrowService.confirmRecord(id, { blockNumber })`. If no record exists, create a CONFIRMED DEPOSIT record from the event. **This needs a new service method; `confirmRecord` only confirms existing records.** A mismatching API-recorded record becomes `FAILED`. |
| `EscrowFunded` | `commitmentId` (indexed), `token` (indexed), `amount` | Informational. `recomputeFunding` already reports `FUNDED` from confirmed records. Use it as a consistency check. |
| `FundsReleased` | `commitmentId` (indexed), `migrationRef` (indexed bytes32), `recipient` (indexed), `token`, `amount`, `approvers` (address[] that signed) | Find the `Execution` with `migrationPrId = bytes32ToUuid(migrationRef)`. When the release transaction is seen, call `ExecutionsService.markSubmitted(id, txHash)`. Once final, call `markConfirmed(id, { blockNumber })`; this also runs the Chain Reaction Engine. Then record a CONFIRMED RELEASE `EscrowRecord`. |
| `FundsRefunded` | `commitmentId` (indexed), `owner` (indexed), `token` (indexed), `amount`, `reason` (uint8: 0 Cancelled, 1 Expired) | Record a CONFIRMED REFUND `EscrowRecord`; `recomputeFunding` then reports `REFUNDED`. Reconcile the commitment to `CANCELLED` or `EXPIRED`. |

If a release transaction submitted by the relayer reverts, call
`ExecutionsService.markFailed(id, reason)`.

## Backend → chain (transactions the backend sends)

| When | Call | Key |
| --- | --- | --- |
| Event processing triggers a linked commitment | `CommitmentRegistry.trigger(id, uuidToBytes32(event.id))` | Event-oracle key (`TRIGGER_ROLE`) |
| A migration reaches its required approvals | `EscrowManager.release(id, uuidToBytes32(migrationPr.id), deadline, signers, signatures)`, with signers in ascending address order | Any relayer key; it holds no authority |
| The Chain Reaction Engine activates a child whose parent executed on-chain | `CommitmentRegistry.triggerByParent(childId)` | Any key |

Sponsors sign `register`, `activate`, `cancel`, `deposit` and `refund` in
their own wallet; the backend never holds their keys.

### Release approval (EIP-712)

Domain: `{ name: "NEXORA Escrow", version: "1", chainId, verifyingContract: <EscrowManager> }`.

```
ReleaseApproval(uint256 commitmentId,bytes32 migrationRef,address recipient,address token,uint256 amount,uint256 deadline)
```

`recipient`, `token` and `amount` must be the registered values, so a
signature is valid only for the exact payout the approver saw.
`EscrowManager.releaseApprovalDigest(...)` returns the digest for
cross-checking. Approvers sign with `eth_signTypedData_v4` when they approve a
migration in the review screen. Contract wallets (Safe) are supported through
ERC-1271.

## Release, refund and expiry rules

- **Deposit**: owner only; in the registered token; while Registered, Active,
  or Triggered within its window. Total held never exceeds `amount`. Tokens
  that deliver less than requested (fee-on-transfer) are rejected.
- **Release**: status Triggered; `block.timestamp ≤ expiresAt`; held
  `== amount`; signature deadline not passed; `migrationRef ≠ 0`; at least
  `requiredApprovals` distinct approvers with valid signatures. Pays exactly
  `amount` to `recipient`, once.
- **Refund**: owner only; the full held balance. Allowed after Cancelled
  (before trigger) or Expired (`expiresAt` passed without execution;
  `refund` expires the commitment itself if needed). Never after Executed.
- **Pause**: blocks registration, lifecycle changes, deposits, releases and
  refunds on the paused contract. It does not stop time: settlement windows
  keep running.

## Deployment record

`blockchain/scripts/deploy.ts` writes `blockchain/deployments/<network>.json`
with the contract addresses and the EIP-712 domain. The backend will need
`ESCROW_MANAGER_ADDRESS`, `COMMITMENT_REGISTRY_ADDRESS` and
`CHAIN_START_BLOCK`, plus its oracle and relayer keys. Add these to its
validated configuration when the listener is built; the keys go in a secret
store, never in `.env` files that are committed.

## Required backend changes (next phase)

1. A migration adding on-chain links: `Commitment.onchainId`,
   `Commitment.onchainExpiresAt`, and a processed-log table keyed by
   `(chainId, txHash, logIndex)`.
2. `EscrowService`: create a confirmed record from a chain event when none
   was recorded through the API, and mark mismatching records `FAILED`.
3. `BlockchainModule`: a finalized-block log poller and a relayer for
   `trigger`, `release` and `triggerByParent`.
4. Frontend: wallet transactions for register, activate, deposit, cancel and
   refund, and `signTypedData` in the review panel.
