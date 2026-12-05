# Polygon Amoy: deployment and testnet verification runbook

Status: **not yet executed.** Nothing in this repository has been deployed
to Amoy, and no Amoy transaction has been verified. This runbook is the
procedure to do it. Every step uses real Amoy transactions signed by your own
testnet wallets. Record the evidence in the table at the end and commit
`blockchain/deployments/amoy.json` only after `npm run verify:amoy` passes.

**Contract version 2 (milestone escrow).** Deploy the current contracts: the
EIP-712 domain is `NEXORA Escrow` version `2` and `release` takes a milestone
index (see "Breaking changes from v1" in `docs/blockchain-integration.md`).
`verify:amoy` fails on a record that still says version `1`. Run the backend
migrations (`npm --prefix backend run prisma:deploy`) before starting the
backend against the new deployment.

Run everything on a machine you control (your own computer). Keys stay in
the Hardhat keystore or in git-ignored `.env` files, and never go into chat,
issues, commits or screenshots.

## 0. What you need first

| Need | Why | How |
| --- | --- | --- |
| Five **new, testnet-only** accounts | Separate admin, oracle, relayer and faucet keys keep a server compromise from taking over the contracts | Create them in MetaMask (or `cast wallet new`). Never reuse a wallet that has held mainnet funds |
| | deployer/admin | Deploys and administers both contracts. Its key is used only for the deployment |
| | event oracle | Backend key holding `TRIGGER_ROLE` only (`ORACLE_PRIVATE_KEY`) |
| | relayer | Backend key with **no** role (`RELAYER_PRIVATE_KEY`): submits `triggerByParent` and signed releases |
| | faucet | Owns the test token and mints it for the in-app faucet (`FAUCET_PRIVATE_KEY`) |
| | 2 user wallets | "Account 1" (sponsor / upstream maintainer) and "Account 2" (downstream maintainer) in MetaMask |
| Amoy POL | Gas | About 1 POL for the deployer (the dry run prints the estimated cost: ~8.2M gas), 0.05–0.1 for each of the others |
| Amoy RPC URL | Reads and sends | The public `https://rpc-amoy.polygon.technology`, or an Alchemy/Infura Amoy URL. A URL containing an API key is a secret |
| Three public GitHub repositories you control | Each project needs its own repository; release and PR evidence is checked against it | `demo-lib` (upstream, with **published** releases `v1.0.0` and `v2.0.0`), `demo-app` (downstream, with one PR), `demo-consumer` (depends on `demo-app`, for the chain reaction) |
| `GITHUB_TOKEN` (optional) | Raises the GitHub API rate limit for verification | Fine-grained token with read-only access to public repositories |
| Etherscan API key (optional) | Publishes the contracts' source on PolygonScan (§4) | A free key from etherscan.io; the v2 API uses one key for every Etherscan-family explorer, Amoy included. Treat it as a secret |

## 1. Pre-deployment audit (already done in code; re-run before deploying)

```bash
cd blockchain && npm test && npm run typecheck
```

The audit settled the following, so you don't need to re-check them by hand:

| Item | Value |
| --- | --- |
| Solidity compiler | `0.8.28`; `deploy:amoy` uses the `production` build profile (optimizer on, 200 runs) |
| Chain id | `hardhat.config.ts` pins `amoy` to `80002`; `deploy.ts` refuses to run if the RPC reports another chain |
| Registry ↔ escrow binding | Ignition calls `bindEscrowManager` once; `deploy.ts` and `verify-deployment.ts` check both directions |
| Oracle | `TRIGGER_ROLE` only; `deploy.ts` refuses on Amoy if the oracle is the admin, and the backend refuses an oracle that holds the admin role |
| Relayer | No role at all; checked by `deploy.ts`, `verify-deployment.ts` and the backend at start-up |
| Token | `MockERC20` (6 decimals, `tUSD`) deploys only on 31337, 1337 or 80002; owner set by `NEXORA_TOKEN_OWNER` |
| Listener start block | `startBlock` in the deployment record → `CHAIN_START_BLOCK` |
| Finality | `CHAIN_FINALITY=finalized` (the default) on Amoy: logs are applied only once the RPC's `finalized` block covers them |

## 2. Configure the deployment (secrets in the keystore)

```bash
cd blockchain
npx hardhat keystore set POLYGON_AMOY_RPC_URL
npx hardhat keystore set AMOY_DEPLOYER_PRIVATE_KEY
```

For source verification on PolygonScan (optional, §4):

```bash
npx hardhat keystore set ETHERSCAN_API_KEY
```

The keystore is encrypted with a password and is not in the repository. A
git-ignored `blockchain/.env` works too (see `blockchain/.env.example`).

## 3. Dry run, then deploy

The dry run checks the chain id, the addresses, every account's balance, and
role separation. It sends nothing:

```bash
NEXORA_ADMIN=<deployer address> \
NEXORA_EVENT_ORACLE=<oracle address> \
NEXORA_RELAYER=<relayer address> \
NEXORA_TOKEN_OWNER=<faucet address> \
NEXORA_DEPLOY_MOCK_TOKEN=true \
npm run deploy:amoy
```

If it prints `Preflight failed`, fix what it names; nothing was deployed.
When the plan looks right, deploy by repeating the command with
`NEXORA_CONFIRM_DEPLOY=amoy` added.

The script then:
1. Deploys `CommitmentRegistry`, `EscrowManager` and `MockERC20` through Ignition.
2. Re-reads every receipt from the RPC.
3. Checks the bytecode, the binding, the roles and the token owner.
4. Writes `blockchain/deployments/amoy.json` with the addresses, every transaction hash and block, the start block and the EIP-712 domain.

If the run is interrupted, re-run the same command. Ignition resumes from
`ignition/deployments/chain-80002/journal.jsonl` and doesn't redeploy.

## 4. Verify the deployment independently

```bash
NEXORA_RELAYER=<relayer address> npm run verify:amoy
```

This is read-only and needs no key. It must end with `All N checks passed`.
Also open each transaction hash on <https://amoy.polygonscan.com> and confirm
it shows **Success**. Then commit `blockchain/deployments/amoy.json` and
`blockchain/ignition/deployments/chain-80002/`. Both are public data with no
secrets.

Optionally, publish the source code so anyone can read the contracts on
PolygonScan (needs `ETHERSCAN_API_KEY`, §2; sends no transaction and costs
nothing):

```bash
npm run explorer-verify:amoy
```

It verifies every contract in the Ignition deployment `chain-80002` with the
constructor arguments recorded in its journal. Each contract page on
<https://amoy.polygonscan.com> should then show a green **Contract** tab with
the source. This was wired up and checked against the local deployment
(which has no explorer, so it stops there); it has not run against Amoy.

## 5. Connect the backend (`backend/.env`, git-ignored)

```bash
BLOCKCHAIN_ENABLED=true
CHAIN_ID=80002
CHAIN_RPC_URL=<Amoy RPC URL>            # secret if it embeds an API key
CHAIN_FINALITY=finalized
CHAIN_LOG_BLOCK_RANGE=500               # lower it if the RPC rejects eth_getLogs ranges
COMMITMENT_REGISTRY_ADDRESS=<from verify:amoy>
ESCROW_MANAGER_ADDRESS=<from verify:amoy>
TEST_TOKEN_ADDRESS=<from verify:amoy>
CHAIN_START_BLOCK=<from verify:amoy>
ORACLE_PRIVATE_KEY=<oracle key>
RELAYER_PRIVATE_KEY=<relayer key>
FAUCET_PRIVATE_KEY=<faucet key>         # optional; never the admin key
GITHUB_TOKEN=<optional read-only token>
```

Start the backend and check `GET http://localhost:4000/api/chain/status`. It
must report `healthy: true`, `chainId: 80002`, `rpcChainId: 80002` and no `problems`. If it reports
a problem (wrong chain, missing bytecode, binding, roles), the listener and
relayer stay off. The frontend needs no change: it reads the chain
configuration from the backend.

## 6. End-to-end workflow on Amoy

Use the app at `http://localhost:5173` with MetaMask. Every step below is a
real wallet signature or transaction. After each on-chain step, wait for the
UI to show the transaction as **confirmed**. On Amoy, `finalized` usually lags
the head by about a minute or two. Note each transaction hash.

| # | Who | Action | Expected evidence |
| --- | --- | --- | --- |
| 1 | Account 1 | Sign in. Register project **demo-lib** (repo `…/demo-lib`). If MetaMask is on another network, the app offers **Switch to Polygon Amoy** | Wrong-network detection and switch work |
| 1 | Account 2 | Register **demo-app** (repo `…/demo-app`, payout = Account 2). Add dependency → demo-lib `^1.0.0` | |
| 1 | Account 1 | Register **demo-consumer** (repo `…/demo-consumer`). Add dependency → demo-app | |
| 1 | Account 1 | New commitment C1: sponsor and upstream demo-lib, downstream demo-app, Breaking change ≥ High, major bump, 1 approval, Token contract = **Use the Polygon Amoy test token**, amount 100 | Draft commitment |
| 2 | Account 1 | On C1's **On-chain escrow** card: **Sign registration** | Register tx hash; the card switches to the linked view after finality |
| 2 | Account 1 | **Activate on-chain** on the card | Activate tx hash |
| 3 | Account 1 | Wallet menu → **Request … test tokens**, check **Test token balance**, then on the card **1. Approve tUSD** and **2. Deposit** 100 | Approve tx hash, deposit tx hash |
| 4 | — | Wait for **Confirmed on-chain 100 / 100** | Listener-confirmed deposit, not the wallet's word |
| 1 | Account 2 | New commitment C2: sponsor and upstream demo-app, downstream demo-consumer, trigger **Migration completed**, 1 approval, tUSD 50 | |
| 2 | Account 2 | **Chain reaction parent** = C1, **Sign registration**, **Activate on-chain**, approve and deposit 50 | Tx hashes, confirmed deposit |
| 5 | Account 1 | Event monitor → Register event: demo-lib, Breaking change, Critical, previous `1.0.0`, new `2.0.0`, Source URL `https://github.com/<you>/demo-lib/releases/tag/v2.0.0`, tick **Verify against GitHub**, Register & process | Event shows **Verified**: GitHub confirmed the published release and the previous release |
| 6–7 | — | C1 becomes Triggered off-chain; the oracle sends `trigger` | Oracle trigger tx hash; C1 **Triggered** on-chain |
| 8 | Account 2 | Migration workspace → submit the PR URL from **demo-app** | PR verified against GitHub |
| 9 | Account 1 | Maintainer review → **Sign and approve** (EIP-712 in MetaMask) | Signature stored; signer recovered and checked by the backend |
| 10 | — | The relayer sends `release` once the quorum is reached; or **Submit release transaction** on the execution page from any wallet | Release tx hash |
| 11 | — | `FundsReleased` event in the release receipt | Check below |
| 12 | — | Execution shows **Confirmed** with the tx link; the escrow card shows 0 held | Database record written by the listener |
| 13 | — | The relayer calls `triggerByParent(C2)` | Tx hash; C2 **Triggered** on-chain with source ParentExecuted |
| 14 | — | Rescan, below | No new rows |
| 15 | Account 1 | Milestone escrow: new commitment C3 with **Pay in milestones** (e.g. 60 tUSD / 30 days and 40 tUSD / 1 day, 1 approval each), register (the card shows the plan), activate, deposit 60 then 40 | Register tx (`registerWithMilestones`), two deposit tx hashes |
| 16 | — | Trigger C3 (a new verified release event), submit and approve a PR for milestone 1, release | Release tx hash; milestone 1 **Released**, C3 back to **Triggered**, 60 paid |
| 17 | — | After milestone 2's day passes: the relayer sends `expireMilestone`, then Account 1 refunds 40 from the card | Expire and refund tx hashes; milestone 2 **Expired**, C3 **Executed**; balances deposited 100 = released 60 + refunded 40 + held 0 |

Independent checks, read-only, run from `blockchain/`:

```bash
NEXORA_INSPECT_COMMITMENTS=<C1 on-chain id>,<C2 on-chain id> npm run verify:amoy
NEXORA_INSPECT_TX=<release tx hash>,<triggerByParent tx hash> npm run verify:amoy
```

The first prints each commitment's on-chain status, escrow balances and every
event with its transaction and finality. The second prints the decoded
`FundsReleased` (recipient, token, amount, approvers) and
`CommitmentTriggered` events.

Duplicate prevention (step 14). Run it with the backend still running; it
rewinds the listener and waits for it to catch up:

```bash
npm --prefix backend run chain:rescan -- --from <CHAIN_START_BLOCK>
```

It must print `OK: the rescan created no duplicate records`. Avoid other
activity in the app while it runs, because new events or executions would
look like growth.

## 7. Evidence table (fill in from real results only)

| Feature | Status | Evidence |
| --- | --- | --- |
| Amoy contract deployment | | Deployment tx hashes from `amoy.json` |
| Registry and escrow binding | | `verify:amoy` output |
| Source verified on PolygonScan (optional) | | `explorer-verify:amoy` output, contract pages |
| MetaMask connection | | Network switch observed in the browser |
| Token approval | | Approve tx hash |
| Escrow deposit | | Deposit tx hash, listener-confirmed |
| GitHub event verification | | Event page: Verified, with detail |
| Maintainer signature | | Signature record, recovered signer |
| Escrow release | | Release tx hash, `FundsReleased` |
| Backend payment confirmation | | Execution CONFIRMED, RELEASE escrow record |
| Downstream activation | | `triggerByParent` tx hash |
| Duplicate prevention | | `chain:rescan` output |
| Milestone release (partial payment) | | Release tx hash, `FundsReleased` with `milestoneIndex` |
| Milestone expiry and refund | | `MilestoneExpired`, `MilestoneRefunded` tx hashes; `NEXORA_INSPECT_COMMITMENTS` shows the invariant holding |
