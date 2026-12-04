# Blockchain integration

How the NEXORA backend reads and drives the contracts in `blockchain/`, and
how the frontend wallet uses them.

**Status.** Implemented and tested end to end against a local Hardhat chain
(contracts deployed from the build artifacts; no mocked chain events).
This document describes **contract version 2 (milestone escrow)**; see
"Milestone escrow (v2)" and "Breaking changes from v1" below.
**Not yet verified on Polygon Amoy**: no Amoy deployment or real Amoy
transaction has been made from this repository; see "Polygon Amoy" below.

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
Registered[1] ──activate──► Active[2] ──trigger──► Triggered[3] ──every milestone settled──► Executed[4]
     │                         │                       │                (at least one released)
     └──cancel─────────────────┴──► Cancelled[5]       └──every milestone expired unpaid──► Expired[6]
```

Each commitment has 1–10 milestones (`Milestone` status: Pending[1] →
Open[2] at trigger → Released[3] or Expired[4]). A milestone is *settled*
when it is Released or Expired. `register()` creates exactly one milestone
with the commitment's amount, window and threshold (v1 behaviour).

## Trust model

| Fact | Proven by | Who can cause it |
| --- | --- | --- |
| Commitment ownership | `msg.sender` at `register` | The sponsor wallet; activate/cancel are owner-only |
| Escrow funded | Tokens actually received by `EscrowManager` (balance-checked) | Only the commitment owner can deposit |
| Migration approved for payout | EIP-712 `ReleaseApproval` signatures from a quorum of the commitment's approvers, verified on-chain (ECDSA or ERC-1271) | Approver wallets; anyone may submit the signatures |
| Milestone released | `EscrowManager.release(id, milestoneIndex, …)` succeeding (`markMilestoneReleased`) | Only the EscrowManager bound once to the registry |
| Commitment executed | Every milestone settled, at least one released | Follows from releases and expiries |
| Commitment triggered | `trigger` by owner or `TRIGGER_ROLE`; or `triggerByParent` after the registered parent milestone was released (or, with `parentMilestone = 0`, every parent milestone) | Owner, NEXORA event oracle, anyone (chain reaction) |
| Milestone expired / refunded | Block time past the milestone's `expiresAt` | Anyone can expire a milestone (`expireMilestone`); `refund` expires overdue milestones itself; refunds go only to the owner |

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
| `CommitmentMilestonesSet` | `commitmentId` (indexed), `amounts`, `settlementWindows`, `requiredApprovals` (arrays), `parentMilestone` | Ignored: the plan is read with `milestonesOf` during registration verification. |
| `MilestoneReleased` | `commitmentId`, `milestoneIndex`, `executionRef` (all indexed) | Requires a `FundsReleased` for the same milestone in the same receipt; the milestone is marked RELEASED there. |
| `MilestoneExpired` | `commitmentId`, `milestoneIndex` (indexed), `by` (the caller; the EscrowManager when `refund` expires it) | Fails open executions of that milestone, marks it EXPIRED (rejecting pending PRs for it) and recomputes funding. |
| `CommitmentExecuted` | `commitmentId` (indexed), `executionRef` (indexed bytes32 = `MigrationPR.id` of the last release), `executedAt` | Emitted when every milestone is settled; sets the on-chain status EXECUTED. |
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
- The milestone plan (`milestonesOf`) equals the off-chain plan: same count,
  and per milestone the same amount (base units), window and threshold.
- `parentMilestone` does not exceed the parent's milestone count.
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
| `FundsReleased` | `commitmentId` (indexed), `migrationRef` (indexed bytes32), `recipient` (indexed), `milestoneIndex`, `token`, `amount`, `approvers` (address[] that signed) | The amount must equal the milestone's allocation. Find the `Execution` with `migrationPrId = bytes32ToUuid(migrationRef)` and this `milestoneIndex`; `markConfirmed` marks the milestone RELEASED and runs the Chain Reaction Engine. Record a CONFIRMED RELEASE `EscrowRecord` with `milestoneIndex`. |
| `MilestoneRefunded` | `commitmentId`, `milestoneIndex` (indexed), `amount` | Record a CONFIRMED REFUND `EscrowRecord` with `milestoneIndex`. Requires a `FundsRefunded` in the same receipt. |
| `FundsRefunded` | `commitmentId` (indexed), `owner` (indexed), `token` (indexed), `amount`, `reason` (uint8: 0 Cancelled, 1 Expired) | Expired refunds: ignored, after checking it equals the sum of its `MilestoneRefunded` logs (rejected otherwise). Cancellation refunds (no milestone logs): record the REFUND. |

If a release transaction submitted by the relayer reverts, call
`ExecutionsService.markFailed(id, reason)`.

## Backend → chain (transactions the backend sends)

| When | Call | Key |
| --- | --- | --- |
| Event processing triggers a linked commitment | `CommitmentRegistry.trigger(id, uuidToBytes32(event.id))` | Event-oracle key (`TRIGGER_ROLE`) |
| A migration reaches its milestone's required approvals | `EscrowManager.release(id, milestoneIndex, uuidToBytes32(migrationPr.id), deadline, signers, signatures)`, with signers in ascending address order | Any relayer key; it holds no authority |
| The Chain Reaction Engine activates a child whose registered parent milestone was released (or whose parent is fully executed) | `CommitmentRegistry.triggerByParent(childId)` | Any key |
| An open milestone is past its deadline (chain block time) | `CommitmentRegistry.expireMilestone(id, milestoneIndex)` | Relayer key; permissionless |

Sponsors sign `register`, `activate`, `cancel`, `deposit` and `refund` in
their own wallet; the backend never holds their keys.

### Release approval (EIP-712)

Domain: `{ name: "NEXORA Escrow", version: "2", chainId, verifyingContract: <EscrowManager> }`.

```
ReleaseApproval(uint256 commitmentId,uint256 milestoneIndex,bytes32 migrationRef,address recipient,address token,uint256 amount,uint256 deadline)
```

`recipient`, `token` and `amount` (the milestone's allocation) must be the
registered values, so a signature is valid only for the exact payout of that
milestone. It cannot be replayed for another milestone, commitment, escrow
deployment (domain) or chain. The backend sets `deadline` to the milestone's
on-chain `expiresAt`.
`EscrowManager.releaseApprovalDigest(...)` returns the digest for
cross-checking. Approvers sign with `eth_signTypedData_v4` when they approve a
migration in the review screen. Contract wallets (Safe) are supported through
ERC-1271.

## Release, refund and expiry rules

- **Deposit**: owner only; in the registered token; while Registered, Active,
  or Triggered within its window. Total held never exceeds `amount`. Tokens
  that deliver less than requested (fee-on-transfer) are rejected.
- **Release** (per milestone): commitment Triggered; the milestone Open and
  `block.timestamp ≤` its `expiresAt`; held `≥` the milestone's amount
  (partial funding is enough for the milestone being paid); signature
  deadline not passed; `migrationRef ≠ 0` and never used before by any
  milestone (`executionRefUsed`); at least the milestone's
  `requiredApprovals` distinct approvers with valid signatures. Pays exactly
  the milestone's amount to `recipient`, once.
- **Refund**: owner only. After Cancelled: the whole held balance. While
  Triggered, Executed or Expired: only the unpaid allocations of expired
  milestones (overdue Open milestones are expired first). Funds needed by an
  Open milestone are never refunded; a second refund reverts
  `NothingToRefund`.
- **Accounting**: `deposited = released + refunded + held` at all times,
  per commitment (`accountOf`, `heldBalance`), with per-milestone figures in
  `milestoneAccountOf`.
- **Pause**: blocks registration, lifecycle changes, deposits, releases and
  refunds on the paused contract. It does not stop time: settlement windows
  keep running.

## Milestone escrow (v2)

A commitment's reward can be split into 1–10 milestones. Each has an
allocation, a deadline (days after the trigger) and an approval threshold.
Allocations must add up exactly to the commitment amount; the commitment's
`deadlineDays` and `requiredApprovals` are the longest milestone deadline and
the highest milestone threshold (the registry derives and stores the same).

**Contracts.** `registerWithMilestones(params, milestones, parentMilestone)`
(with `settlementWindow` and `requiredApprovals` 0 in `params`) stores the
plan; `register()` stays and creates one milestone. At trigger every
milestone opens with its own `expiresAt`. Milestones are approved, released,
expired and refunded independently. Deposits may be partial: a release needs
only that milestone's allocation in escrow (`InsufficientEscrow` otherwise).
A child registered with `parentMilestone = k` (1-based) can be triggered once
parent milestone `k-1` is released; with `0`, once every parent milestone is
released.

**Backend.** `Milestone` rows (see `docs/data-model.md`) mirror the plan.
Released and refunded amounts are never stored on a milestone: they are
derived from CONFIRMED `EscrowRecord`s (`milestoneIndex`), which the listener
writes only from final logs. Off-chain the workflow is sequential: a
migration PR is submitted for one OPEN milestone (`milestoneIndex`, default
the first open one), reviewed against that milestone's threshold, and its
execution releases that milestone. After a confirmed release the commitment
returns to `TRIGGERED` while milestones remain open, and becomes `EXECUTED`
(or `EXPIRED`, if none was released) once all are settled. The relayer
sends `expireMilestone` for open milestones past their deadline by chain
block time. `GET /commitments/:id/funding` returns `balances`: deposited,
released, refunded, held, locked (held for pending/open milestones),
unlocked (refundable), pending (unconfirmed deposits), `invariantHolds`, and
per-milestone accounting. `fundingGap` is what pending/open milestones still
need beyond the held balance (0 once every milestone is settled).

**Frontend.** Commitment Studio: "Pay in milestones" editor (allocation,
days, approvals per row; derived total, deadline and threshold). Commitment
page: milestones card with status, deadline, released/refunded/remaining and
the release transaction; escrow balances; registration with
`registerWithMilestones` and a parent-milestone choice; deposits prefilled
with what unsettled milestones still need; refund of expired allocations.
Migration workspace and review: the submission's milestone and its
threshold. Execution explorer: milestone per payment with its transaction
hash. Dashboard: released, locked, refunded and pending per token. Wallet
transactions show Pending → Submitted → Confirmed (or Failed); a mined
transaction stays *Submitted* until the listener has recorded it.

## Breaking changes from v1

v2 contracts are not ABI-compatible with v1. A v1 deployment must be
replaced, not upgraded (the contracts are not upgradeable); no v1 deployment
exists on Amoy, so nothing on a public network is affected.

| Change | Impact |
| --- | --- |
| `release(id, migrationRef, deadline, signers, sigs)` → `release(id, milestoneIndex, migrationRef, deadline, signers, sigs)` | Callers and the relayer pass the milestone index (0 for single-milestone commitments) |
| EIP-712 domain version `"1"` → `"2"`; `ReleaseApproval` gains `milestoneIndex` | v1 signatures are invalid; approvers re-sign. `/chain/config` and `deployments/*.json` advertise version 2 and `verify-deployment` rejects a v1 record |
| `FundsReleased` gains `milestoneIndex` (new topic0) | Listeners must use the v2 ABI (`blockchain/abi/`) |
| `NotFullyFunded` → `InsufficientEscrow(id, held, required)` | Release needs only the milestone's allocation |
| Registry `markExecuted` removed → `markMilestoneReleased` | Only the EscrowManager calls it |
| Refunds while Triggered/Executed cover expired milestones only | v1 refunded the whole balance after expiry; v2 never refunds funds still needed by an open milestone |
| New events `CommitmentMilestonesSet`, `MilestoneReleased`, `MilestoneExpired`, `MilestoneRefunded` | Handled by the listener |
| Commitment status may go `EXECUTING → TRIGGERED` (more milestones open) and `TRIGGERED/MIGRATION_SUBMITTED/APPROVED → EXECUTED` (last milestone settled by expiry) | API clients that assumed one cycle per commitment |
| `fundingStatus`/`fundingGap` measure open milestone allocations | A settled commitment reports a gap of 0 |
| CHAIN_REACTION events are verified by a confirmed on-chain milestone release (not the parent's EXECUTED status) | Children can activate on a parent milestone |
| Database: additive migrations `20261204201811_milestone_escrow_v2` (backfills one "Full migration" milestone per existing commitment, status mapped from the commitment) and `20261204213000_execution_per_milestone` (one live execution per milestone instead of per commitment) | Existing data stays valid; no reset needed |

## Deployment record

`blockchain/scripts/deploy.ts` writes `blockchain/deployments/<network>.json`
with the contract addresses, the admin, oracle, relayer and token-owner
addresses, the start block, the EIP-712 domain, and every deployment
transaction (`futureId`, hash, block, created address). Each transaction is
re-read from the RPC before it is recorded. `scripts/verify-deployment.ts`
(`npm run verify:local` / `verify:amoy`) re-checks a record, read-only:
receipts, created addresses, bytecode, binding, roles and the EIP-712 domain.
It also prints the backend settings to copy: `COMMITMENT_REGISTRY_ADDRESS`,
`ESCROW_MANAGER_ADDRESS`, `TEST_TOKEN_ADDRESS` and `CHAIN_START_BLOCK`. Keys
go in a secret store or a local, git-ignored `.env`, never in committed files
(see `docs/environment.md`).

## Implementation

### Database (`backend/prisma/migrations/2026120418*`)

Two additive migrations:

- `Commitment`: `onchainChainId`, `onchainId`, `onchainOwner`,
  `onchainStatus`, `onchainApprovers`, `onchainAmount` (base units),
  `onchainParentId`, `onchainRegisteredTxHash`, `onchainLinkedAt`,
  `settlementExpiresAt`; unique `(onchainChainId, onchainId)`; a CHECK that
  the link is all-or-nothing.
- `Event`: `verificationStatus` (`UNVERIFIED` / `VERIFIED` / `FAILED`),
  `verifiedAt`, `verificationDetail`.
- `EscrowRecord.logIndex`; uniqueness moved from `txHash` to
  `(txHash, logIndex)` (one transaction may emit several deposits), with a
  partial unique index keeping API-recorded (log-less) hashes unique.
- `ContractDeployment` (address and code hash per chain, checked at start),
  `ProcessedLog` (unique `(chainId, txHash, logIndex)`: the duplicate guard),
  `ChainSyncState` (listener cursor), `ChainTransaction` (every transaction
  the backend sends; a partial unique index allows one live transaction per
  commitment, kind and milestone), `ReleaseSignature` (unique
  `(migrationPrId, signer)`).
- v2 (`20261204201811_milestone_escrow_v2`, `20261204213000_execution_per_milestone`):
  `Milestone`, `milestoneIndex` on `EscrowRecord`, `MigrationPR`,
  `Execution`, `ReleaseSignature` and `ChainTransaction`,
  `Commitment.onchainParentMilestone`, the `EXPIRE_MILESTONE` transaction
  kind, and one live execution per milestone.

### Backend (`backend/src/modules/blockchain`)

| Piece | What it does |
| --- | --- |
| `ChainClientService` | Before any read and every 5 minutes: RPC chain id = `CHAIN_ID`; contract code at both addresses; registry ↔ escrow binding; oracle holds `TRIGGER_ROLE` and no admin role; relayer holds no role; faucet key owns the token; code hashes match the recorded deployment. Any failure stops the listener and relayer. |
| `ChainListenerService` | Polls `eth_getLogs` for both addresses up to the final block (`CHAIN_FINALITY`). Each log must come from a configured address, decode against the exported ABI, have a successful receipt in the same block containing that exact log, and not be in `ProcessedLog`. Handler effects, the `ProcessedLog` row and an audit entry commit in one transaction. The cursor advances only after a whole range succeeds. |
| `ChainEventHandlersService` | `CommitmentRegistered` → `RegistrationVerifierService` → link (compare-and-set). `Activated` / `Triggered` / `Cancelled` / `Expired` → on- and off-chain status. `Deposited` → `EscrowService.confirmRecord` for a matching API record, else `createConfirmedFromChain`; mismatches fail the pending record. `FundsReleased` → RELEASE record, `ExecutionsService.markSubmitted`/`markConfirmed` (which runs the Chain Reaction Engine). `FundsRefunded` → REFUND record. |
| `RegistrationVerifierService` | Links a registration only when the owner maintains the sponsor project and every term matches: off-chain id, the three project ids, token, amount (token decimals), recipient, required approvals, settlement window, approvers (upstream/sponsor maintainers independent of downstream), parent. Anyone may register any id on-chain; nothing else is linked (squatting is rejected and audited). |
| `EventVerificationService` | `MANUAL` events are never verified. `GITHUB` events are checked against GitHub: the release exists, is published and matches the version (and the previous version's release exists); the advisory is published with at least the stated severity; the repository is archived for deprecation/abandonment. `CHAIN_REACTION` events require a CONFIRMED RELEASE escrow record, written by the listener from a final log, for the execution's transaction and milestone. |
| `ChainRelayerService` | `trigger` (oracle key) only for linked, on-chain ACTIVE commitments triggered off-chain by a VERIFIED event. `triggerByParent` (relayer key) when the registered parent milestone is RELEASED (or, for `parentMilestone = 0`, the parent is EXECUTED). `release` (relayer key) when stored EIP-712 signatures reach the milestone's quorum and the escrow holds its allocation. `expireMilestone` (relayer key) for open milestones past their deadline by chain block time. Every call is simulated, recorded, then followed to a final receipt; a reverted release marks the execution FAILED. |
| `ReleaseSignaturesService` | Builds the `ReleaseApproval` typed data for the PR's milestone (amount = its allocation, deadline = its on-chain expiry), verifies a signature recovers to the reviewer's wallet and that the wallet is a registered approver, and assembles the `release` call. For linked commitments only signed approvals count towards the quorum. |
| `FaucetService` | Mints `FAUCET_AMOUNT` test tokens to the caller's wallet, once per cooldown. Test chains only. |

Endpoints (`/api/chain`): `GET config` (public; no secrets), `GET status`,
`POST status/verify` (admin), `POST faucet`, `GET commitments/:id/registration`,
`GET commitments/:id/activity`, `GET migrations/:id/release-approval`,
`POST migrations/:id/release-signature`, `GET executions/:id/release-package`,
`POST events/:id/verify`. Approving a migration of a linked commitment
(`POST /migrations/:id/approvals` with `APPROVE`) requires `releaseSignature`.

Chain reaction safety: on-chain parent ids are always lower than child ids (a
parent must exist when a child is registered), a commitment leaves ACTIVE
once, and `ChainTransaction` allows one live trigger per commitment, so
neither duplicate nor circular execution is possible.

### Frontend

- `lib/chain/WalletProvider.tsx`: account and network of the injected wallet
  next to `GET /chain/config`; `ready` only when the wallet is the signed-in
  account on the configured chain. Network switch with
  `wallet_switchEthereumChain`, falling back to `wallet_addEthereumChain`.
  Disconnect revokes the site permission (where supported) and signs out.
- Top bar: network badge (wrong network → switch button); account menu with
  test-token balance, faucet and disconnect.
- Commitment page, "On-chain escrow" card: register (parameters prepared and
  pre-checked by the backend), activate, approve + deposit, cancel, refund,
  contract-read escrow balance, and the activity recorded from final blocks.
- Migration review: "Sign and approve" requests an `eth_signTypedData_v4`
  release signature; a separate card adds one for an earlier approval.
- Execution page: "Submit release transaction" from the release package.
- Event page: verification badge and "Verify now".
- Every wallet transaction is simulated first, then shown as *pending* with its
  hash, *included in block N*, and only shown as confirmed once the backend
  listener has recorded it.

ethers is loaded on demand, so read-only pages do not download it.

## Running locally against Hardhat

```bash
cd blockchain && npx hardhat node
```

```bash
cd blockchain && npx hardhat run scripts/deploy.ts --network localhost
```

Then set in `backend/.env`: `BLOCKCHAIN_ENABLED=true`, `CHAIN_ID=31337`,
`CHAIN_RPC_URL=http://127.0.0.1:8545`, the three addresses and start block
from `blockchain/deployments/localhost.json`, `CHAIN_FINALITY=2`, and the
oracle/faucet keys of the Hardhat development accounts you granted roles to.
Hardhat only mines on transactions; with confirmations-based finality, blocks
become final as later blocks are mined.

## Polygon Amoy

**Not deployed and not verified.** No Amoy transaction has been made from
this repository yet. The full procedure is in
[`docs/amoy-deployment.md`](amoy-deployment.md), with the evidence to record:
1. keys in the keystore;
2. a dry run;
3. a confirmed deployment;
4. `verify:amoy`;
5. backend configuration;
6. the 14-step wallet workflow;
7. `chain:rescan`.

The tooling it uses has been exercised against a real local Hardhat node only:
- `deploy.ts` preflight: chain id, minimum balance, separate oracle, relayer
  and faucet accounts, and gas on each;
- the post-deployment checks;
- the transaction record;
- `verify-deployment.ts`, including a tampered record that fails;
- `chain:rescan`: a full rewind re-read 12 logs as duplicates and created no rows;
- a backend restart that resumed from its cursor.

## Tests

- `blockchain/`: 80 contract tests (`npx hardhat test`), 18 of them in
  `test/Milestones.test.ts`: plan registration and allocation errors,
  independent releases with per-milestone thresholds, partial funding,
  signature binding (milestone, recipient, amount, commitment), expired and
  non-approver signatures, duplicate release and reference reuse, concurrent
  releases, expiry and refund (including three milestones settled
  independently), never refunding open funds, cancellation refund, chain
  reaction by parent milestone, reentrancy and a failing token transfer, with
  `deposited = released + refunded + held` asserted after each scenario.
- `backend/test/blockchain.e2e-spec.ts`: 19 integration tests against a real
  Hardhat node: wrong chain id, EOA and swapped addresses, over-privileged
  keys, squatted and mismatched registrations, unconfirmed (non-final) logs,
  foreign-contract logs, duplicate logs and full re-scans, deposit
  confirmation and creation, bogus deposits, GitHub verification negatives,
  oracle triggering only after verification, EIP-712 digest equality with the
  contract, tampered and wrong-signer signatures, relayed and wallet-submitted
  releases, the parent → child chain reaction (exactly once), cancel and
  refund.
- `backend/test/milestones.e2e-spec.ts`: 15 integration tests against a real
  Hardhat node: a two-milestone commitment funded in two deposits, released
  partially, its second milestone expired by the relayer and refunded once;
  a child triggered by parent milestone 1; a commitment with both milestones
  released (one execution each); a sponsor refund that expires an overdue
  milestone in the same transaction; accounting compared with the contract;
  every record backed by a receipt; re-scan and restart without duplicates.
- `frontend/src/lib/chain/*.test.ts(x)`: units, network switching, balance
  reads, typed-data signing, wallet readiness.
- `frontend/e2e/onchain.mjs`: the whole flow in Chromium against Hardhat, the
  backend and the app — wrong-network detection and switch, faucet and
  balance, registration, activation, approve + deposit, GitHub verification
  and oracle trigger, signed approval, release, and a check that no log was
  rejected or duplicated; then (steps 13–18) a two-milestone commitment
  created in Commitment Studio, registered with `registerWithMilestones`,
  funded in two deposits, milestone 1 submitted, approved and released,
  milestone 2 expired on-chain and refunded from the UI, with balances
  checked against the contract and the dashboard:

  ```bash
  E2E_DATABASE_URL=postgresql://USER@HOST:PORT/postgres npm --prefix frontend run e2e:chain
  ```

  It creates and drops its own database (`nexora_e2e_<id>`).

## Known limitations

- Polygon Amoy is untested (above): no deployment, no transaction.
- GitHub events are verified by fetching the release or advisory named by the
  event's source URL from the GitHub API (pull). There is no GitHub webhook
  receiver; an event is registered in the app (or API) with
  "Verify against GitHub", then checked server-side.
- Reorgs deeper than the finality setting are not handled; on Amoy use
  `finalized`.
- The whole-commitment expiry path (`CommitmentExpired`, every milestone
  expired unpaid) is covered by contract tests only, and a relayer release
  that reverts is implemented but has no dedicated integration test.
- Off-chain, milestones are worked one at a time (one PR in review per
  commitment); on-chain, approvals are independent, so milestones may also be
  released in any order by submitting signatures directly.
- The UI offers a refund for an open milestone only once the browser clock is
  past its deadline; anyone can expire a milestone on-chain earlier by chain
  time (the relayer does).
