# PS-BLK-01 execution evidence (local Hardhat chain)

**Everything here comes from runs on 2026-12-05 against a local Hardhat chain
(chain id 31337) with the real compiled contracts.** Nothing ran on Polygon
Amoy or any public network; no Cloud Run deployment exists. Transaction hashes
in the screenshots are local-chain hashes and cannot be looked up on an
explorer. GitHub was a **local stand-in** HTTP server (127.0.0.1); no real
GitHub repository, webhook or API was used.

| File | What it is | Result |
| --- | --- | --- |
| `browser-scenario.log` | `frontend/e2e/scenario.mjs`: Hardhat node, backend (listener, oracle, relayer), GitHub stand-in, Vite app and Playwright | 10/10 steps passed |
| `ps-blk-01-scenario.e2e.log` | `backend/test/ps-blk-01-scenario.e2e-spec.ts` (verbose) | 24/24 passed |
| `blockchain.e2e.log` | `backend/test/blockchain.e2e-spec.ts`, including the simulated on-chain trigger test | 20/20 passed |
| `contracts-test.log` | `blockchain` Hardhat tests (summary) | 80 passing |
| `screenshots/demo-step-1…6-*.png` | `/demo` steps for the run in `browser-scenario.log` | — |
| `screenshots/journey.png` | `/commitments/:id/journey` for the same run | — |

## The A → B → C run in `browser-scenario.log`

1. Library A, Project B (depends on A `^1.4.0`), Project C (depends on B) and
   Project D (A `^2.0.0`, unaffected) are registered.
2. B commits 1000 tUSD in two milestones (WHEN breaking change in A, IF
   severity ≥ HIGH and the installed range is affected, THEN fund the
   migration), registers it on-chain and deposits into `EscrowManager`.
3. C commits 300 tUSD as an on-chain child of B's milestone 1.
4. Library A's v2.0.0 release arrives as a webhook: unsigned refused, signed
   processed, duplicate ignored. B direct and C transitive are affected; D is not.
5. A contributor submits the migration PR; self-approval is refused; a Library
   A maintainer signs the EIP-712 release.
6. Milestone 1 (600 tUSD) is released on-chain, and C's commitment is started
   by `triggerByParent` (screenshot `demo-step-6-settle.png`).

## Known labelling issue in these screenshots

`demo-step-4-event.png` shows a green **"GitHub-verified"** badge. That badge is
rendered by the frontend from `provenance` and is **inaccurate for this run**:
the release was confirmed by the local stand-in, as the "Verification" line
beside it now states ("confirmed by a local GitHub stand-in at 127.0.0.1:…, not
GitHub"). The journey API reports `verificationAuthority: LOCAL_GITHUB_STANDIN`;
the badge fix is listed in [../frontend-integration-checklist.md](../frontend-integration-checklist.md).

## Reproduce

```bash
cd frontend && E2E_DATABASE_URL=postgresql://USER@HOST:PORT/postgres node e2e/scenario.mjs
```
