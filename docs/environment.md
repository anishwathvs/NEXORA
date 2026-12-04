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

## Backend — `backend/.env`

Validated at startup by `src/config/env.validation.ts`; invalid values stop the
server with a clear error.

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `NODE_ENV` | no | `development` | `development`, `test` or `production` |
| `PORT` | no | `4000` | HTTP port |
| `API_PREFIX` | no | `api` | Global route prefix |
| `CORS_ORIGINS` | no | `http://localhost:5173` | Comma-separated allowed origins |
| `DATABASE_URL` | for DB access | — | `postgresql://USER:PASSWORD@HOST:PORT/DB?schema=public` |
| `POLYGON_AMOY_RPC_URL` | later phases | — | Amoy JSON-RPC endpoint |
| `CHAIN_ID` | no | `80002` | Target chain id |

`DATABASE_URL` is read by both the Prisma CLI (`prisma.config.ts`) and the API.
The API starts without it and reports `database.configured: false` on
`/api/health`.

## Blockchain — `blockchain/.env`

Not needed to compile or test. Required only when targeting `--network amoy`.
Resolved lazily via Hardhat `configVariable()`; the Hardhat keystore
(`npx hardhat keystore set <NAME>`) takes precedence over the environment.

| Variable | Description |
| --- | --- |
| `POLYGON_AMOY_RPC_URL` | Amoy JSON-RPC endpoint |
| `AMOY_DEPLOYER_PRIVATE_KEY` | Testnet-only deployer key (prefer the keystore) |
