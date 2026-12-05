# PS-BLK-01 acceptance scenario: Library A → Project B → Project C

The official scenario, and where each step is implemented and tested. Every
on-chain step runs against a real Hardhat node with the real contracts. No
chain response is mocked.

| # | Step | Implemented in | Verified by |
| --- | --- | --- | --- |
| 1 | Register Library A; repository checked on GitHub; control proved by a signed webhook | `projects`, `repository-verification.service.ts`, `event-adapter` | scenario e2e §1 |
| 2–4 | Critical release v2.0.0 arrives as a signed `release` webhook. It is verified against GitHub's API, and the affected projects are found by version range: B direct (^1.4.0), C transitive, D unaffected (^2.0.0) | `event-adapter`, `events.service.ts`, `version-impact.ts`, `event-verification.service.ts` | scenario e2e "2–4", browser scenario |
| 5 | B declares its dependency on A (`^1.4.0`) | `dependencies` | scenario e2e |
| 6 | B's WHEN (breaking change in A) / IF (severity ≥ HIGH, version affected) / THEN (pay 1000 tUSD in 2 milestones) commitment, registered on-chain | `commitments`, `CommitmentRegistry.registerWithMilestones` | scenario e2e §6 |
| 7 | B funds the escrow: 500 tUSD first, then the remaining 500 | `EscrowManager.deposit`, listener | scenario e2e §7 |
| 8 | B's commitment triggers. The oracle sends `trigger` only for the VERIFIED event (or, on a test chain with `ALLOW_SIMULATED_ONCHAIN_TRIGGER=true`, for a SIMULATED event, which stays UNVERIFIED) | `chain-relayer.service.ts` | scenario e2e §8; `blockchain.e2e-spec.ts` "simulated events" |
| 9–10 | Contributor (a B maintainer) submits the PR; GitHub PR metadata is fetched and stored | `migrations` | scenario e2e §9–10 |
| 11 | Only Library A's maintainers are registered as on-chain approvers | `registration-verifier.service.ts`, `approversOf` | scenario e2e §11 |
| 12 | A Library A maintainer approves with an EIP-712 release signature | `approvals`, `release-signatures.service.ts` | scenario e2e §12 |
| 13 | Self-approval, approval by B's maintainers, outsiders and a forged signature are all refused | `approvals.service.ts` | scenario e2e §13 |
| 14–15 | `EscrowManager.release` pays milestone 1 (600 tUSD) to B's payout address. The receipt and the final `FundsReleased` / `MilestoneReleased` logs are recorded | relayer, listener | scenario e2e §14–15 |
| 16 | deposited = released + refunded + held, both in NEXORA's records and in the contract | `escrow.service.ts`, `accountOf` | scenario e2e §16 |
| 17 | C's commitment is an on-chain child of B's milestone 1 | `registerWithMilestones(…, parentMilestone=1)` | scenario e2e §17 |
| 18 | After the parent release is final, a MIGRATION_COMPLETED reaction event triggers C, and the relayer sends `triggerByParent` | `chain-reaction.service.ts`, relayer | scenario e2e §18 |
| 19 | The child's event, state change and transaction history are recorded | `/chain/commitments/:id/activity` | scenario e2e §19 |
| 20–22 | `/commitments/:id/journey` shows the whole chain, with provenance, the verifying authority (the e2e GitHub is a stand-in and is labelled `LOCAL_GITHUB_STANDIN`), notifications and per-condition WHEN/IF results | `journey` module, `JourneyPage.tsx` | scenario e2e "Journey view", browser scenario |
| — | `/demo`: the same run as a read-only six-step guided walkthrough ([guided-demo.md](guided-demo.md)) | `features/demo/` | `DemoPage.test.tsx`, `demoModel.test.ts`, browser scenario "guided demo" |

## Negative paths covered

| Case | Expected outcome |
| --- | --- |
| Unsigned, zero-signature or other-project-signed webhook | 401; nothing is stored |
| Same delivery id resent | `duplicate`; no second event |
| Same release delivered with a new delivery id | Matched to the existing event; the commitment triggers once |
| Approval by the submitter, B's maintainers or an unrelated user | 403 |
| Release signature from a wallet that is not a registered approver | 400 |
| Escrow holds 500 and the milestone needs 600 | The relayer skips with the reason; the contract itself reverts with `InsufficientEscrow` |
| Release transaction that **reverts on-chain** (the escrow was paused in the same block) | The execution becomes FAILED, the commitment returns to APPROVED, nothing is paid, no reaction event is created, and C stays ACTIVE |
| Retrying a failed release | Allowed once, only for upstream or sponsor maintainers. A second retry returns 409 |
| Release mined but not yet final | Execution stays SUBMITTED; no reaction; the relayer does not trigger C |
| The paid PR submitted again for milestone 2 | 409 |
| Replaying the mined release transaction | Reverted by the contract |
| `triggerByParent` called before the parent milestone is released | Reverted with `ParentMilestoneNotReleased` |
| Reaction handled again, `triggerByParent` called again, or the whole chain re-scanned | One reaction event, one `TRIGGER_BY_PARENT` transaction; re-calling reverts with `InvalidStatus`; nothing is recorded twice |

## Running it

```bash
# backend/: dedicated scenario test (Hardhat node started by the test)
TEST_DATABASE_URL=postgresql://…/nexora_test npx vitest run --config ./vitest.config.e2e.ts test/ps-blk-01-scenario.e2e-spec.ts

# frontend/: the same scenario through the running stack, checked in Chromium
E2E_DATABASE_URL=postgresql://…/postgres node e2e/scenario.mjs

# the same, then keep the stack running to browse /demo (Ctrl+C stops it)
KEEP_RUNNING=1 E2E_DATABASE_URL=postgresql://…/postgres node e2e/scenario.mjs
```

## What is not proven here

- **GitHub.** Both runs use recorded GitHub answers: a test double in the
  backend suite, and a local HTTP stand-in in the browser run. They exercise
  NEXORA's real verification and PR-metadata code paths, but do not prove
  anything about a real repository. The live check in this environment
  reached only this repository, which has no releases and no pull requests.
- **Polygon Amoy.** Everything ran on a local Hardhat node (chain 31337).
  Nothing has been deployed to Polygon Amoy.
- **Finality.** Finality is the configured 2-block confirmation depth on a
  local node. It is not a public network's finality.
