# NEXORA — Blockchain

Solidity 0.8.28 contracts built and tested with Hardhat 3
(`hardhat-toolbox-mocha-ethers`, ethers v6, Ignition) and OpenZeppelin
Contracts 5. Target network: Polygon Amoy (chain id 80002). **Not deployed to
Amoy yet.**

```bash
npm install
npm run build             # compile (downloads solc 0.8.28 on first run from binaries.soliditylang.org)
npm test                  # Solidity tests (*.t.sol) + mocha/ethers tests (test/*.ts)
npm run typecheck         # build (generates types/) + tsc
npm run abi               # export ABIs and event topics to abi/
npm run abi:check         # fail if abi/ is out of date
npm run node              # local JSON-RPC node on http://127.0.0.1:8545
```

| Path | Contents |
| --- | --- |
| `contracts/` | `CommitmentRegistry`, `EscrowManager`, `MockERC20`, `interfaces/` (see `contracts/README.md`) |
| `contracts/test/` | Solidity tests and test-only helper contracts (reentrant, fee-on-transfer, ERC-1271 wallet) |
| `test/` | TypeScript tests (mocha + chai + ethers) |
| `ignition/modules/` | Ignition modules: `Nexora` (registry + escrow), `MockToken` |
| `scripts/deploy.ts` | Checked deployment (see below) |
| `scripts/export-abi.mjs` | ABI / event-topic export for the backend |
| `abi/` | Committed ABIs and `events.json` |
| `deployments/` | Deployment records for public networks (`localhost.json` is git-ignored) |

Backend integration (events, parameters, listener behaviour, approval
signatures): [`../docs/blockchain-integration.md`](../docs/blockchain-integration.md).

## Deploying

`scripts/deploy.ts` checks the following before sending anything:
- the network is supported;
- the RPC reports the expected chain id (31337 locally, 80002 for Amoy);
- the admin and oracle addresses are valid;
- the admin is the deployer, which is needed to bind the escrow and grant the
  oracle role;
- the deployer has gas funds.

After deploying, it verifies the role and binding wiring and writes
`deployments/<network>.json`. On Amoy it is a **dry run** unless
`NEXORA_CONFIRM_DEPLOY=amoy` is set.

**Local:**

```bash
npm run node                               # terminal 1
npm run deploy:local                       # terminal 2: registry, escrow, test token
```

**Polygon Amoy:**

```bash
npx hardhat keystore set POLYGON_AMOY_RPC_URL
npx hardhat keystore set AMOY_DEPLOYER_PRIVATE_KEY      # testnet-only key
export NEXORA_ADMIN=0x…                    # = the deployer address
export NEXORA_EVENT_ORACLE=0x…             # backend oracle address (a different key)
export NEXORA_DEPLOY_MOCK_TOKEN=true       # optional: test token on Amoy
npm run deploy:amoy                        # dry run: prints the plan, sends nothing
NEXORA_CONFIRM_DEPLOY=amoy npm run deploy:amoy
```

`deploy:amoy` compiles with the `production` profile (optimizer on). Commit the
resulting `deployments/amoy.json` and `ignition/deployments/chain-80002/`.

After deployment, move admin rights to a multisig:
1. `grantRole(DEFAULT_ADMIN_ROLE, multisig)` and `grantRole(PAUSER_ROLE, …)`
   on both contracts;
2. then `renounceRole` from the deployer.

## Credentials

The `amoy` network reads `POLYGON_AMOY_RPC_URL` and `AMOY_DEPLOYER_PRIVATE_KEY`
through `configVariable()`, only when that network is used. Prefer the encrypted
keystore (above); `blockchain/.env` (see `.env.example`) also works. The deploy
script never reads or prints them.
