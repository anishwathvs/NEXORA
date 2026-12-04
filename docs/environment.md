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

| Variable | Default | Description |
| --- | --- | --- |
| `VITE_API_BASE_URL` | `/api` | Base URL of the REST API |
| `VITE_DEV_API_PROXY_TARGET` | `http://localhost:4000` | Vite dev-server proxy target for `/api` |
| `VITE_CHAIN_ID` | `80002` | Target chain id (Polygon Amoy) |
| `VITE_EXPLORER_URL` | `https://amoy.polygonscan.com` | Block explorer for transaction and address links |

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
| `DATABASE_URL` | for DB access | — | `postgresql://USER:PASSWORD@HOST:PORT/DB?schema=public` |
| `TEST_DATABASE_URL` | for e2e tests | — | Disposable database for e2e suites (name must contain `test`; it is truncated) |
| `JWT_SECRET` | **yes** | — | Access-token signing secret, ≥ 32 characters |
| `JWT_EXPIRES_IN_SECONDS` | no | `43200` | Access-token lifetime |
| `AUTH_NONCE_TTL_SECONDS` | no | `300` | Lifetime of a wallet sign-in challenge |
| `ADMIN_WALLET_ADDRESSES` | no | — | Comma-separated wallets granted the `ADMIN` role on sign-in (the only way to become admin) |
| `AUTH_URI` | no | first `CORS_ORIGINS` entry | URI written into the sign-in message |
| `AUTH_DOMAIN` | no | host of `AUTH_URI` | Domain written into the sign-in message; wallets show it to the user |
| `AUTH_RATE_LIMIT_PER_MINUTE` | no | `20` | Requests per client IP per minute to `/auth/nonce` and `/auth/verify` |
| `TRUST_PROXY` | no | `false` | `true` only behind one trusted reverse proxy, so rate limits use the forwarded client IP |
| `GITHUB_API_URL` | no | `https://api.github.com` | GitHub REST API base URL |
| `GITHUB_TOKEN` | no | — | GitHub token (rate limits, private repositories) |
| `GITHUB_TIMEOUT_MS` | no | `5000` | Timeout for GitHub API calls |
| `RISK_EVENT_WINDOW_DAYS` | no | `90` | Incident look-back window for the Risk Radar |
| `POLYGON_AMOY_RPC_URL` | later phases | — | Amoy JSON-RPC endpoint |
| `CHAIN_ID` | no | `80002` | Target chain id |

`DATABASE_URL` is read by both the Prisma CLI (`prisma.config.ts`) and the API.
The API starts without it and reports `database.configured: false` on
`/api/health`.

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
| `NEXORA_DEPLOY_MOCK_TOKEN` | `true` / `false`; default `true` locally, `false` on Amoy |
| `NEXORA_CONFIRM_DEPLOY` | Must equal the network name (`amoy`) to deploy to a public network; otherwise the script is a dry run |
