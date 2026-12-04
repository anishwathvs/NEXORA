# NEXORA — Blockchain

Solidity contracts built and tested with Hardhat 3 (`hardhat-toolbox-mocha-ethers`,
ethers v6). Target network: Polygon Amoy (chain id 80002). **Nothing is deployed
in this phase.**

```bash
npm install
npm run build             # compile contracts (downloads solc 0.8.28 on first run)
npm test                  # Solidity tests (*.t.sol) + mocha/ethers tests (test/*.ts)
npm run node              # local JSON-RPC node on http://127.0.0.1:8545
```

| Path | Contents |
| --- | --- |
| `contracts/` | Solidity sources (see `contracts/README.md` for planned contracts) |
| `contracts/test/` | Solidity tests |
| `test/` | TypeScript tests (mocha + chai + ethers) |
| `hardhat.config.ts` | Compiler profiles and networks (`hardhatMainnet`, `hardhatOp`, `amoy`) |

## Amoy credentials

The `amoy` network reads `POLYGON_AMOY_RPC_URL` and `AMOY_DEPLOYER_PRIVATE_KEY`
through `configVariable()`, only when that network is used. Prefer the encrypted
keystore for the key:

```bash
npx hardhat keystore set AMOY_DEPLOYER_PRIVATE_KEY
npx hardhat keystore set POLYGON_AMOY_RPC_URL
```

Alternatively set them in `blockchain/.env` (see `.env.example`). Use a
testnet-only account.
