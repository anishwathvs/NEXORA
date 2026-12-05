# Security audit before public deployment (Stage F, December 2026)

This audit reviewed the dependencies, the HTTP layer, the GitHub webhooks,
the container and Cloud Run configuration, the database migrations and the
contracts, before any public deployment. It was done in a development
container. Nothing was deployed and no cloud or blockchain resources were
created. The commands that reproduce each check are at the end.

Severity: **High** means exploitable remotely with real impact. **Medium**
means a real weakness that needs a specific situation. **Low** means
hardening or information exposure. **Info** means a design limit, documented.

## Findings

| # | Finding | Severity | Status |
| --- | --- | --- | --- |
| 1 | `ws` 8.21.0 (GHSA-37g9-w4hg-h9qr, memory exhaustion through unbounded pong replies) pinned by `ethers` 6.17.0, in the backend and frontend production trees | High per npm; **not reachable** | Fixed: `ws` 8.23.1 through npm `overrides` |
| 2 | `effect` 3.20.0 (GHSA-7589-6fvf-x4pw, ReDoS in `Schema.TemplateLiteral`) pinned by `@prisma/config` 7.10.1 | High per npm; **not reachable** | Fixed: `effect` 3.22.6 through `overrides` |
| 3 | `minimatch` 11.0.9 (GHSA-3924-r96c-gp9w) in `@nestjs/cli`, build-time only | Low | Fixed: 11.0.10 through `overrides` |
| 4 | No Content-Security-Policy, HSTS, Permissions-Policy or cross-origin isolation headers | Medium | Fixed |
| 5 | Rate limiting covered only `/auth/nonce` and `/auth/verify`; the global guard order let unauthenticated floods reach token checks uncounted | Medium | Fixed: API-wide per-IP limit, checked before authentication |
| 6 | A stored session was dropped on any error while it was restored (429, 503, network), so a busy or restarting server signed users out | Low (availability) | Fixed: only 401 ends the session; other errors retry for ~70 s |
| 7 | The webhook receiver answered 404 for an unregistered repository and 401 for a bad signature, so unsigned requests could list registered repositories | Low | Fixed: the same 401 for both |
| 8 | A leaked project webhook secret could not be revoked without rotating the master secret for every project | Medium | Fixed: per-project rotation |
| 9 | Chain error messages could quote the private RPC URL, which carries the API key for hosted providers, into logs, `ChainTransaction` rows and `/chain/status` | Medium (only in chain mode with a keyed RPC URL) | Fixed: the private RPC URL is redacted |
| 10 | Logs had ANSI colour codes and no severity, which Cloud Logging cannot read | Low (operations) | Fixed: `LOG_FORMAT=json` in the image |
| 11 | Base image referenced by tag only | Low | Fixed: pinned by digest |
| 12 | With chain mode off, the header badge read "Polygon Amoy · 80002 · off-chain only" | Low (accuracy) | Fixed: "Off-chain only"; the network is named in the tooltip as not configured |

### 1–3. Dependencies

**Reachability.**

- `ws` is the Node WebSocket client behind ethers' `WebSocketProvider`. The
  backend uses only `JsonRpcProvider` over HTTP(S). `CHAIN_RPC_URL` accepts
  `ws://`, but no code creates a WebSocket provider. The browser bundle uses
  the injected wallet and contains no `ws` code.
- `@prisma/config` loads `prisma.config.ts` for the Prisma CLI, which only
  the migration job runs, and never calls `Schema.TemplateLiteral`.

**Fix.** npm suggested downgrades to `ethers` 5 and `prisma` 6
(`npm audit fix --force`), which would break the app; that was not run.
Patched releases of the same major versions exist, so `package.json`
`overrides` lift the pinned copies to them.

**Result.** `npm audit` reports 0 vulnerabilities for `backend/` and
`frontend/`, production and development dependencies alike. A unit test
(`backend/src/security/dependency-floor.spec.ts`) fails if a lockfile change
brings back a vulnerable `ws` or `effect`.

**Not fixed: the Hardhat toolchain in `blockchain/`.** It never ships in the
image. After the same `ws` override, `npm audit` there still reports
advisories in `zod` 3 (inside `hardhat`), and in `glob`/`minimatch` (inside
`mocha` and `typechain`). Every fix npm offers is a major-version change of a
Hardhat dependency (`npm audit fix --force`), which was not applied. They
affect only developers running the contract tests.

### 4. HTTP headers

The API and the built frontend are served from one origin, so every response
now carries:

- `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`.
  This means no inline script, no inline `<style>`, no third-party origin and
  no framing. React sets inline styles through the CSSOM, which `style-src`
  does not restrict. The wallet is reached through the injected provider,
  not the network.
- `Strict-Transport-Security: max-age=63072000; includeSubDomains`, only when
  the request arrived over HTTPS. Behind Cloud Run that is judged from
  `X-Forwarded-Proto`, and only with `TRUST_PROXY=true`, so a client cannot
  fake it.
- `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: no-referrer`,
  `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`,
  `Cross-Origin-Opener-Policy: same-origin`,
  `Cross-Origin-Resource-Policy: same-origin`, and `Cache-Control: no-store`
  on API responses.

The accessibility audit, which drives every screen, was run against the
production container and checks that no screen logs a CSP violation. Unit
tests cover the headers, HSTS (and that a client cannot spoof it) and CORS.

### 5. Rate limiting

Two per-IP limits, enforced by one global guard that runs before
authentication:

| Limit | Default | Applies to |
| --- | --- | --- |
| `API_RATE_LIMIT_PER_MINUTE` | 600 | Every route, as one counter per client; GitHub webhooks included; health probes exempt |
| `AUTH_RATE_LIMIT_PER_MINUTE` | 20 | `/auth/nonce` and `/auth/verify`, each counted separately |

A refused request gets 429 with `Retry-After`. Counters are kept in memory
per instance (see Unresolved risks). The e2e suite checks the auth limit,
the API-wide limit (with 401s from unauthenticated requests counted) and the
health exemption.

### 7–8. GitHub webhook isolation

Each project already had its own secret, derived as
`HMAC(GITHUB_WEBHOOK_SECRET, projectId)`. A maintainer of one project cannot
sign deliveries for another; the e2e suite checks this.

**Rotation.** A project's maintainers can now rotate its secret
(`POST /projects/:id/webhook/rotate-secret`, a **Rotate secret** button with
confirmation). The new secret is `HMAC(master, projectId:vN)`.

- The previous secret is refused from then on. Other projects are unaffected.
- The audit log records the rotation and its version, never a secret.
- Version 1 is the original derivation, so webhooks installed before this
  change keep working. The migration
  (`20261205110000_webhook_secret_rotation`) only adds a column with a
  default.

Tested in the e2e suite:

| Case | Result |
| --- | --- |
| Valid signature | 202, processed |
| Invalid or missing signature | 401, nothing stored |
| Another project's secret | 401, nothing stored |
| Unregistered repository | 401, the same body as a bad signature |
| Duplicate delivery (same id, same body) | 202 `duplicate`, nothing re-processed |
| Replay under a new delivery id | Matched to the existing event; the commitment is not triggered twice |
| Same delivery id with a different body | 409 |
| Retry of a failed delivery | Processed again; attempts counted |
| Malformed JSON, wrong content type, missing headers, invalid payload | 400 / 415 / 400 / 400 |
| Old secret after rotation | 401; the new secret is accepted; other projects keep theirs |
| Rotation by a non-maintainer or anonymous caller | 403 / 401 |

### 9. Sensitive values in logs and responses

**Reviewed:** every log statement, the exception filter, the audit log
writes and every response that could carry configuration.

- **Logs.** Secrets, private keys and database URLs are never logged.
  Unknown errors are logged with their stack, and the client receives only
  "An unexpected error occurred". Environment validation names a missing or
  invalid variable but never prints its value.
- **Responses.** `/chain/config` returns only public values (addresses,
  chain id, the optional *public* RPC URL). The webhook secret is returned
  only to the project's maintainers and is never logged.
- **The gap.** Error text from the RPC client could include the private
  `CHAIN_RPC_URL`. It is now replaced by `[CHAIN_RPC_URL]` before it is
  logged, stored or returned (`redactRpcUrl`, unit-tested).

## Areas reviewed with no new findings

- **Authentication and authorization.**
  - Wallet sign-in uses a domain-, URI- and chain-bound message, with
    one-time nonces that expire.
  - JWTs are pinned to HS256, with issuer and audience.
  - Global JWT and role guards; only health, `/chain/config`, the signed
    webhook and the two sign-in routes are public.
  - Maintainer checks on every project mutation, webhook settings and secret
    rotation.
- **Input validation.** Every body, query and parameter goes through a Zod
  schema. Request bodies refuse unknown fields; the admin role-change body
  was the one exception and is now strict too. Query strings and GitHub
  payloads drop unknown fields. JSON bodies are capped at Express's 100 kB
  default.
- **Errors.** Prisma errors are mapped to 404/409/400 without internals;
  everything else is a generic 500.
- **Migrations.**
  - All 9 apply cleanly to an empty database, and `prisma migrate diff`
    reports no drift.
  - Upgrading a copy of a populated database through the 5 newer
    migrations kept every row; existing projects got secret version 1.
  - The only `DROP` statements remove indexes that the same migration
    replaces; no table, column or data is dropped.
  - The container never migrates at start-up.
- **Contracts.**
  - EIP-712 domain `NEXORA Escrow` version 2. OpenZeppelin's EIP712 binds
    the chain id and verifying contract and recomputes after a fork.
  - Approvals cover the commitment, milestone, migration reference,
    recipient, token, amount and deadline.
  - Signers must be strictly ascending (no double counting) and registered
    approvers; ECDSA and ERC-1271 signatures are accepted.
  - `release` checks that the milestone is open, inside its settlement
    window and fully funded, then follows checks-effects-interactions under
    `nonReentrant`. The registry marks the milestone released, so neither a
    second payment nor reuse of the reference is possible.
  - Roles: the relayer holds none; only an admin can unpause; the test token
    mints only on test chains. Covered by 80 contract tests, including
    replay, reentrancy and the accounting invariant.
- **Chain listener and relayer.**
  - The listener processes final blocks only, and each log at most once
    (`(chainId, txHash, logIndex)` unique).
  - The database refuses a second live transaction of the same kind for the
    same commitment and milestone.
  - Parent-to-child chain reactions run on-chain through `triggerByParent`
    and are checked by the PS-BLK-01 scenario.
- **Keys in the image and repository.** The image has no `.env`, `.pem` or
  `.key` files, and no Hardhat development key or mnemonic; neither does
  the frontend bundle. Hardhat development keys appear only in local test
  scripts. `.env` files are git-ignored.
- **Container.**
  - Runs as `node`, with root-owned read-only files, and starts on a
    read-only root filesystem.
  - SIGTERM: exit 0 in under 200 ms, every database connection closed.
  - Pool capped by `DATABASE_POOL_MAX`.
  - Readiness depends on PostgreSQL; liveness does not.
  - Blockchain mode is off in the service template.

## Unresolved risks

| Risk | Why it remains | What would address it |
| --- | --- | --- |
| Rate limits are per instance and per IP | In-memory counters; up to 3 instances; many IPs can flood together; users behind one NAT share a limit | A shared store (Redis/Memorystore, extra cost) or Cloud Armor in front of a load balancer |
| Access token in `sessionStorage` | A script running on the page could read it until the tab closes or the token expires (12 h by default) | The CSP above blocks injected scripts; a cookie session (HttpOnly, SameSite) would need CSRF protection and a redesign |
| Master webhook secret | Every project secret is derived from it; rotating it re-keys every repository | Keep it only in Secret Manager; stored random per-project secrets would avoid the single root |
| Replay of a captured delivery under a new delivery id | GitHub does not sign the delivery id or a timestamp | Already harmless: matched to the existing event, processed at most once |
| Webhooks share the API rate limit | A burst of over 600 deliveries a minute from GitHub's addresses to one instance would get 429; GitHub does not retry automatically | Redeliver from the repository's webhook page; raise `API_RATE_LIMIT_PER_MINUTE` if needed |
| Relayer nonces across instances | Two instances could send transactions from the same relayer key | Chain mode requires exactly one instance with always-allocated CPU (docs/cloud-run.md §6) |
| Hot wallets in chain mode | Oracle and relayer keys sit in Secret Manager and process memory | Testnet funds only; Stage G |
| Hardhat toolchain advisories | Fixes need major upgrades of Hardhat's dependencies | Developer machines only; never in the image |
| Base image updates | Pinning by digest stops automatic security updates | Update the digest regularly (docs/cloud-run.md §7.11) |
| Shared-core Cloud SQL, public IP | Demo-sized tier, no SLA; reached only through the IAM-authorised connector | Dedicated tier and private IP for anything beyond a demo |
| No real screen-reader run | Accessibility is checked with axe and keyboard scripts | Manual NVDA/VoiceOver pass |

## Reproducing the checks

```bash
npm --prefix backend audit && npm --prefix frontend audit
npm --prefix backend run typecheck && npm --prefix backend run lint && npm --prefix backend test
TEST_DATABASE_URL=postgresql://…/nexora_test npm --prefix backend run test:e2e
npm --prefix blockchain test
npm --prefix frontend run typecheck && npm --prefix frontend run lint && npm --prefix frontend test && npm --prefix frontend run build
E2E_DATABASE_URL=postgresql://…/postgres node frontend/e2e/onchain.mjs
E2E_DATABASE_URL=postgresql://…/postgres node frontend/e2e/scenario.mjs
docker build -t nexora .   # then run it as in docs/cloud-run.md §2
BASE_URL=http://localhost:8080 API_URL=http://localhost:8080/api node frontend/e2e/a11y.mjs
scripts/cloud-run-smoke.sh http://localhost:8080
```
