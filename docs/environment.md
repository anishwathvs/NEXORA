# Environment variables

Each package has its own template. Create local copies with:

```bash
npm run env:init
```

This copies each `.env.example` to its local file (`frontend/.env.local`,
`backend/.env`, `blockchain/.env`) without overwriting existing files. Local
env files are git-ignored; only templates are committed. **Never commit
credentials.**

## Frontend — `frontend/.env.local`

Only `VITE_*` variables are exposed to the browser, so never put secrets here.
The chain id, contract addresses, explorer and public RPC come from the
backend (`GET /api/chain/config`), so the frontend has no chain settings.

| Variable | Default | Description |
| --- | --- | --- |
| `VITE_API_BASE_URL` | `/api` | Base URL of the REST API |
| `VITE_DEV_API_PROXY_TARGET` | `http://localhost:4000` | Vite dev-server proxy target for `/api` |

Open the app on an origin listed in the backend's `CORS_ORIGINS` (by default
`http://localhost:5173`, not `127.0.0.1`): wallet sign-in from any other
origin is refused with 403.

## Backend — `backend/.env`

Validated at startup by `src/config/env.validation.ts`; invalid values stop the
server with a clear error.

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `NODE_ENV` | no | `development` | `development`, `test` or `production` |
| `PORT` | no | `4000` | HTTP port |
| `API_PREFIX` | no | `api` | Global route prefix |
| `CORS_ORIGINS` | no | `http://localhost:5173` | Comma-separated exact origins (no wildcards, no paths) |
| `DATABASE_URL` | for DB access | — | `postgresql://USER:PASSWORD@HOST:PORT/DB?schema=public`. Cloud SQL from Cloud Run: `postgresql://USER:PASSWORD@localhost/DB?host=/cloudsql/PROJECT:REGION:INSTANCE` (Unix socket) |
| `DATABASE_POOL_MAX` | no | `10` | Most PostgreSQL connections one instance opens (1–100). Keep max instances × this, plus one for migrations, below the server's `max_connections` |
| `STATIC_DIR` | no | — (`/app/frontend/dist` in the image) | Serve the built frontend from this directory (single-container deployments) |
| `LOG_FORMAT` | no | text | `json`: one JSON object per log line with a Cloud Logging `severity`, no colour codes. The container image sets it |
| `TEST_DATABASE_URL` | for e2e tests | — | Disposable database for e2e suites (name must contain `test`; it is truncated) |
| `JWT_SECRET` | **yes** | — | Access-token signing secret, ≥ 32 characters |
| `JWT_EXPIRES_IN_SECONDS` | no | `43200` | Access-token lifetime |
| `AUTH_NONCE_TTL_SECONDS` | no | `300` | Lifetime of a wallet sign-in challenge |
| `ADMIN_WALLET_ADDRESSES` | no | — | Comma-separated wallets granted the `ADMIN` role on sign-in (the only way to become admin) |
| `AUTH_URI` | no | first `CORS_ORIGINS` entry | URI written into the sign-in message |
| `AUTH_DOMAIN` | no | host of `AUTH_URI` | Domain written into the sign-in message; wallets show it to the user |
| `AUTH_RATE_LIMIT_PER_MINUTE` | no | `20` | Requests per client IP per minute to `/auth/nonce` and `/auth/verify` (each counted separately) |
| `API_RATE_LIMIT_PER_MINUTE` | no | `600` | Requests per client IP per minute across the whole API, webhooks included; health checks are exempt. Counted in memory, so per instance |
| `TRUST_PROXY` | no | `false` | `true` only behind one trusted reverse proxy, so rate limits use the forwarded client IP and HSTS is sent when the proxy reports HTTPS |
| `GITHUB_API_URL` | no | `https://api.github.com` | GitHub REST API base URL |
| `GITHUB_TOKEN` | no | — | GitHub token, read-only use: higher rate limits and reading private repositories. What this token may do is never treated as a user's ownership of a repository |
| `GITHUB_REQUIRE_REPOSITORY` | no | `false` | `true`: refuse to register a repository GitHub does not find (400), or cannot be checked (503). `false`: register it with status NOT_FOUND / UNAVAILABLE, shown in the UI |
| `GITHUB_TIMEOUT_MS` | no | `5000` | Timeout for GitHub API calls |
| `GITHUB_WEBHOOK_SECRET` | no | — | Master secret (≥ 32 characters, a Secret Manager secret in production) for GitHub webhooks. Each project's webhook secret is derived from it. Unset: `POST /webhooks/github` answers 503 |
| `RISK_EVENT_WINDOW_DAYS` | no | `90` | Incident look-back window for the Risk Radar |
| `CHAIN_ID` | no | `80002` | Chain id for sign-in messages and the Blockchain module |
| `BLOCKCHAIN_ENABLED` | no | `false` | Enables the chain checks, listener, oracle, relayer and faucet |
| `CHAIN_RPC_URL` | when enabled | — | JSON-RPC endpoint (`POLYGON_AMOY_RPC_URL` is accepted as a fallback) |
| `COMMITMENT_REGISTRY_ADDRESS` | when enabled | — | From `blockchain/deployments/<network>.json` |
| `ESCROW_MANAGER_ADDRESS` | when enabled | — | From the same deployment record; must differ from the registry |
| `TEST_TOKEN_ADDRESS` | no | — | MockERC20 offered in the UI and minted by the faucet |
| `CHAIN_START_BLOCK` | no | `0` | First block the listener reads (the deployment block) |
| `CHAIN_FINALITY` | no | `finalized` | `finalized` or a number of confirmations; only final blocks are processed |
| `CHAIN_POLL_INTERVAL_MS` | no | `15000` | Listener/relayer interval; `0` disables the background loop |
| `CHAIN_LOG_BLOCK_RANGE` | no | `2000` | Max blocks per `eth_getLogs` |
| `CHAIN_PUBLIC_RPC_URL` | no | Amoy public RPC on 80002 | RPC offered to wallets that do not know the chain |
| `CHAIN_EXPLORER_URL` | no | Amoy Polygonscan on 80002 | Explorer used for transaction links |
| `ORACLE_PRIVATE_KEY` | no | — | **Secret.** Event oracle; must hold `TRIGGER_ROLE` and no admin role. Without it, no oracle triggers |
| `RELAYER_PRIVATE_KEY` | no | — | **Secret.** Submits `triggerByParent` and releases; must hold no role. Must differ from the oracle key in production |
| `FAUCET_PRIVATE_KEY` | no | — | **Secret.** MockERC20 owner; refused unless `CHAIN_ID` is 80002, 31337 or 1337 |
| `ALLOW_SIMULATED_ONCHAIN_TRIGGER` | no | `false` | `true` lets the event oracle send `trigger` for a SIMULATED event. Refused at start-up when `NODE_ENV=production` or `CHAIN_ID` is not 80002, 31337 or 1337, and re-checked by the relayer on every run. The event stays UNVERIFIED and the trigger is audited (`event.simulated_onchain_trigger`); release still needs the registered approvers' EIP-712 signatures and a funded escrow |
| `FAUCET_AMOUNT` | no | `1000` | Whole tokens minted per faucet request |
| `FAUCET_COOLDOWN_SECONDS` | no | `3600` | Per-user faucet cooldown |

Keys are validated for format only and never echoed in errors or API
responses. `GET /api/chain/config` returns only public values.

`DATABASE_URL` is read by both the Prisma CLI (`prisma.config.ts`) and the API.
The API starts without it and reports `database.configured: false` on
`/api/health`; `/api/health/ready` answers 503 until the database answers.
The container never applies migrations on its own (see docs/cloud-run.md).

## Blockchain — `blockchain/.env`

Not needed to compile or test. Required only when targeting `--network amoy`.
Compiling downloads solc 0.8.28 from `binaries.soliditylang.org` on first
use, so that host must be reachable.
Resolved lazily via Hardhat `configVariable()`; the Hardhat keystore
(`npx hardhat keystore set <NAME>`) takes precedence over the environment.

| Variable | Description |
| --- | --- |
| `POLYGON_AMOY_RPC_URL` | Amoy JSON-RPC endpoint |
| `AMOY_DEPLOYER_PRIVATE_KEY` | Testnet-only deployer key (prefer the keystore) |

Read by `scripts/deploy.ts` (addresses and flags only, never keys):

| Variable | Description |
| --- | --- |
| `NEXORA_ADMIN` | Admin of both contracts. Required on Amoy; must be the deployer. Defaults to the deployer locally |
| `NEXORA_EVENT_ORACLE` | Address granted `TRIGGER_ROLE` (backend event oracle). Required on Amoy |
| `NEXORA_RELAYER` | Backend relayer address. Optional; when set it must hold no role, differ from the admin on Amoy, and have gas |
| `NEXORA_DEPLOY_MOCK_TOKEN` | `true` / `false`; default `true` locally, `false` on Amoy |
| `NEXORA_TOKEN_OWNER` | Owner of the test token (the faucet account that may mint). Default: the admin. On Amoy use a separate account so `FAUCET_PRIVATE_KEY` is never the admin key |
| `NEXORA_MIN_DEPLOYER_BALANCE` | Minimum deployer balance in POL; default `0.1` on Amoy |
| `NEXORA_CONFIRM_DEPLOY` | Must equal the network name (`amoy`) to deploy to a public network; otherwise the script is a dry run |

Read by `scripts/verify-deployment.ts` (read-only, no key needed):

| Variable | Description |
| --- | --- |
| `NEXORA_RELAYER` | Relayer address to check (else the one in the record) |
| `NEXORA_INSPECT_COMMITMENTS` | Comma-separated on-chain commitment ids: print status, escrow balances and event history |
| `NEXORA_INSPECT_TX` | Comma-separated tx hashes: print receipts and decoded NEXORA events |

See [`amoy-deployment.md`](amoy-deployment.md) for the Amoy procedure.
