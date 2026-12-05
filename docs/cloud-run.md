# Deploying NEXORA to Google Cloud Run

> **Status: prepared, not deployed.** Nothing in this document has been run
> against a Google Cloud project. No project, database, secret or service
> exists, and there is no public URL yet. Every command below that creates
> or changes cloud resources needs the owner's explicit go-ahead. Migrations
> run only as a separate, deliberate step (§7.8).

## 1. Architecture

```
            Browser (wallet)                       GitHub (webhooks)
                   │  HTTPS                               │  HTTPS, HMAC-signed
                   ▼                                      ▼
┌──────────────────────── Cloud Run service "nexora" ─────────────────────────┐
│ one container, Node 22, non-root, read-only image files                     │
│  NestJS API on $PORT:  /api/*   (JWT auth, CORS = the service's own origin) │
│  same process serves the built React app: /, /demo, /assets/* (cached)      │
│  probes: startup → /api/health/ready   liveness → /api/health/live          │
└─────────────┬───────────────────────────────┬───────────────────────────────┘
              │ Unix socket /cloudsql/…       │ env vars resolved at start-up
              ▼                               ▼
   Cloud SQL for PostgreSQL 16         Secret Manager
   (built-in Cloud SQL connector)      DATABASE_URL, JWT_SECRET,
              ▲                         GITHUB_WEBHOOK_SECRET, [GITHUB_TOKEN]
              │ same image, command `prisma migrate deploy`
   Cloud Run job "nexora-migrate"  ◄── executed by hand, only after approval

Build: `gcloud builds submit` (Cloud Build, root Dockerfile) → Artifact Registry
```

- **One origin.** The app and the API share one URL. There is no CORS between
  them, and the wallet sign-in message names that one domain.
- **Off-chain mode.** `BLOCKCHAIN_ENABLED=false` until the Polygon Amoy
  contracts are deployed and verified (see §6). The whole off-chain workflow
  works, including the guided demo when a run is recorded.
- **No development server.** The image holds the Vite production build and
  `nest build` output, started with `node dist/main.js`. The runtime image has
  no dev dependencies; TypeScript remains only as a peer dependency of the
  Prisma CLI.

## 2. What was verified locally (December 2026)

All of this ran in a development container with Docker 29, using the
repository's `Dockerfile`. It does not prove anything about Google Cloud
itself.

| Check | Result |
| --- | --- |
| `docker build` | Succeeded; ~181 MB compressed (gzip of `docker save`). Base image pinned by digest |
| Image contents | Runs as `node`. No `.env`, `.pem` or `.key` files. No Hardhat development key or mnemonic in `dist/`. No compiler or test runner except TypeScript, which is a peer dependency of the Prisma CLI |
| Migrations, run as a one-off container with **no network** (`--network none`), over a Unix socket mounted at `/cloudsql/PROJECT:REGION:INSTANCE` | All 9 migrations applied to an empty scratch database, with no engine downloads |
| Service container, read-only root filesystem, socket mount, secrets from the environment | Ready in under 1 s |
| `/api/health`, `/api/health/live`, `/api/health/ready` | 200 / 200 / 200 |
| Database unreachable | live 200, ready 503 `Database unreachable` |
| No database configured | ready 503 `Database not configured` |
| `JWT_SECRET` missing | Exits 1 with a message that names the variable, no value |
| `/`, `/demo`, `/commitments/:id/journey` | `index.html`, `Cache-Control: no-cache` |
| `/assets/*.js` | `public, max-age=31536000, immutable` |
| `/api/nope`, `/assets/missing.js` | 404, never the app |
| Security headers, CORS | Content-Security-Policy (`'self'` only, no inline script or style), `nosniff`, `DENY`, `no-referrer`, Permissions-Policy, COOP/CORP `same-origin`; HSTS only when the proxy reports HTTPS. A foreign origin gets no `Access-Control-Allow-Origin` |
| `DATABASE_POOL_MAX=5` under 400 concurrent requests | At most 5 PostgreSQL connections |
| SIGTERM (`docker stop -t 10`) | Exited 0 in 87 ms; every database connection closed |
| Memory under load | ~180 MiB |
| 12-step browser workflow against the container | 12/12 |
| Accessibility audit (axe, WCAG 2.2 AA) against the container, with the CSP active | 25 screens, 0 violations, 40/40 checks, no CSP violations |
| `scripts/cloud-run-smoke.sh http://localhost:8080` | All checks passed |

**Sandbox caveat.** The build container in the development sandbox could not
reach npm until it trusted the sandbox's TLS-intercepting proxy. A local
copy of the Dockerfile added that CA to the throw-away build stage only; it
is not in the repository, and the runtime stage starts from a clean base
image. Cloud Build needs nothing of the kind.

## 3. Recommended Cloud Run settings

| Setting | Value | Why |
| --- | --- | --- |
| Region | `asia-south1` (Mumbai) for users in India; `us-central1` otherwise | Both are Cloud Run **Tier 1** (same price). Put Cloud SQL in the same region. The Cloud SQL prices quoted in §8 are the published `us-central1` ones; Mumbai's were not readable |
| CPU / memory | 1 vCPU, 512 MiB | ~180 MiB measured under load |
| Billing | Request-based (`cpu-throttling: "true"`) | The off-chain app does no background work |
| Min instances | 0 normally; 1 on a demo day | Zero costs nothing when idle. One avoids a cold start and is billed at the idle rate |
| Max instances | 3 | Caps cost and database connections: 3 × 5 + 1 ≤ max_connections |
| Concurrency | 40 | Node is single-threaded; each instance has a 5-connection pool |
| Request timeout | 60 s | GitHub calls time out after 5 s; nothing is long-running |
| Startup probe | `GET /api/health/ready`, every 3 s, 20 failures | A new revision gets traffic only once PostgreSQL answers |
| Liveness probe | `GET /api/health/live`, every 30 s, 3 failures | Never touches the database, so an outage does not cause restart loops |
| Ingress / auth | `all`, `allUsers` may invoke | Browsers and GitHub webhook deliveries must reach it; the app does its own JWT auth |
| Rate limits | `API_RATE_LIMIT_PER_MINUTE=600`, `AUTH_RATE_LIMIT_PER_MINUTE=20` (defaults) | Per client IP, counted per instance; health probes are exempt |
| Logging | stdout → Cloud Logging (automatic); the image sets `LOG_FORMAT=json`, so each line is a JSON entry with a `severity` | No secrets are logged; private keys are never echoed; a private RPC URL is redacted from chain errors |
| Monitoring | Cloud Monitoring uptime check on `/api/health/ready`; alert on 5xx rate and instance count | Optional; set up after the first deployment |

All of this is in `deploy/cloud-run/service.example.yaml`.

### CORS and the domain

`CORS_ORIGINS` must be exactly the origin users open, because it is also
written into the wallet sign-in message (`AUTH_URI` / `AUTH_DOMAIN`).

- Cloud Run gives a service a deterministic URL,
  `https://nexora-PROJECT_NUMBER.REGION.run.app`. `gcloud ... describe` may
  also print an older hash-style URL; both work.
- Give people the URL that `CORS_ORIGINS` names. To use the other one, change
  `CORS_ORIGINS` to match.

**Custom domain.** Cloud Run domain mapping is not offered in every region.
The alternatives are a global external HTTPS load balancer (a separate monthly
charge) or Firebase Hosting in front. Whichever you choose, set
`CORS_ORIGINS` to the new origin, deploy a new revision, and update every
GitHub webhook URL.

## 4. Configuration and secrets

### Secrets: Secret Manager only, never in Git, YAML or a command line

| Secret name | Environment variable | Required | How it is created |
| --- | --- | --- | --- |
| `nexora-database-url` | `DATABASE_URL` | yes | Built from the generated database password (§7.5): `postgresql://nexora:PASSWORD@localhost/nexora?host=/cloudsql/PROJECT:REGION:nexora-pg` |
| `nexora-jwt-secret` | `JWT_SECRET` | yes | `openssl rand -hex 32` |
| `nexora-github-webhook-secret` | `GITHUB_WEBHOOK_SECRET` | yes, for webhooks (without it, `POST /api/webhooks/github` answers 503) | `openssl rand -hex 32` |
| `nexora-github-token` | `GITHUB_TOKEN` | optional | A fine-grained GitHub token with **no** permissions, read access to public repositories only. It raises GitHub's rate limit; typed into a hidden prompt on your machine |
| *(chain mode only, later)* `nexora-oracle-key`, `nexora-relayer-key`, `nexora-chain-rpc-url` | `ORACLE_PRIVATE_KEY`, `RELAYER_PRIVATE_KEY`, `CHAIN_RPC_URL` | no | See §6. Do not create these before Stage G is approved |

The secret values are generated on your machine and piped straight into
`gcloud`; none is ever printed. Never paste a secret into chat, an issue or a
pull request.

### Public configuration (plain environment variables in the service YAML)

| Variable | Value |
| --- | --- |
| `CORS_ORIGINS` | The service URL, e.g. `https://nexora-PROJECT_NUMBER.REGION.run.app` |
| `ADMIN_WALLET_ADDRESSES` | Comma-separated lowercase addresses, or empty |
| `DATABASE_POOL_MAX` | `5` |
| `GITHUB_REQUIRE_REPOSITORY` | `false` |
| `CHAIN_ID` | `80002` (named in sign-in messages) |
| `BLOCKCHAIN_ENABLED` | `false` |
| *(in the image)* `NODE_ENV=production`, `STATIC_DIR=/app/frontend/dist`, `TRUST_PROXY=true` | Do not override. Cloud Run sets `PORT` (8080); do not set it |

Every variable is described in `docs/environment.md`.

### Service accounts and permissions (least privilege)

| Principal | Role | Scope |
| --- | --- | --- |
| `nexora-run@PROJECT_ID.iam.gserviceaccount.com` (runtime for the service and the migration job) | `roles/cloudsql.client` | project |
| same | `roles/secretmanager.secretAccessor` | each NEXORA secret individually, not the project |
| `allUsers` | `roles/run.invoker` | the `nexora` service only, not the migration job |
| You (the deployer) | Owner, or Cloud Run Admin + Cloud SQL Admin + Secret Manager Admin + Artifact Registry Admin + Cloud Build Editor + Service Account User on `nexora-run` | project |

Cloud Build pushes the image with the project's default build service
account. If `gcloud builds submit` fails with a permission error on Artifact
Registry or logging, grant that account `roles/artifactregistry.writer` and
`roles/logging.logWriter`. Which account Cloud Build uses depends on when the
project was created.

## 5. PostgreSQL (Cloud SQL)

- **Instance.** PostgreSQL 16 (what the tests run on), Enterprise edition,
  `db-f1-micro` for a demo or `db-g1-small` for more headroom. 10 GB SSD with
  auto-increase, zonal, automated daily backups, deletion protection on.
  Shared-core tiers are **not covered by the Cloud SQL SLA**.
- **Connection.** Use Cloud Run's built-in Cloud SQL connector, which gives a
  Unix socket at `/cloudsql/PROJECT:REGION:INSTANCE`:

  ```
  postgresql://nexora:PASSWORD@localhost/nexora?host=/cloudsql/PROJECT:REGION:nexora-pg
  ```

  The host part is ignored when `host=` names a socket directory. This form
  was tested with both the app's driver (`pg` through `@prisma/adapter-pg`)
  and the Prisma CLI. The password is hex, so it never needs URL-encoding.
  The connector encrypts and authorises the connection through IAM; the
  instance needs no authorised networks.
- **Pool.** Each instance opens at most `DATABASE_POOL_MAX` connections
  (default 10, set to 5 here), with a 10 s connect timeout and a 30 s idle
  timeout.
  - Keep **max instances × pool + 1** (the migration job) **+ a few** (admin)
    below the instance's `max_connections`.
  - With 3 × 5 + 1 = 16 this fits the small tiers.
  - Confirm the actual value after creating the instance (Cloud console →
    the instance → Flags), because I could not read Google's flags page from
    this environment.
  - If you raise max instances, lower the pool or choose a larger tier.
- **Migrations.**
  - The image **never** migrates on start-up. Before, the container ran
    `prisma migrate deploy` every time it started; that has been removed.
  - Migrations run as the Cloud Run job `nexora-migrate`, with the same image
    and the command `prisma migrate deploy`, executed by hand (§7.8) only
    after explicit approval. Take a backup first.
  - Migrations are forward-only: rolling back a revision does not roll back
    the schema.
  - Repository state: all 9 migrations apply cleanly to an empty database,
    and `prisma migrate diff` reports no drift against `schema.prisma`.

## 6. Integrations

### GitHub

- **API.** `https://api.github.com` with a 5 s timeout. Without
  `GITHUB_TOKEN` the anonymous rate limit applies; the app reports
  rate-limited and unavailable checks honestly instead of failing.
- **Webhook endpoint.**
  - URL: `POST https://SERVICE_URL/api/webhooks/github`. It must be publicly
    reachable without Google authentication, because GitHub cannot send
    identity tokens. That is why the service allows `allUsers`.
  - Content type: `application/json`.
  - Events: *Releases* and *Repository advisories*.
- **Secret per project.** Each project's secret is
  `HMAC(GITHUB_WEBHOOK_SECRET, projectId)`. A maintainer copies it from the
  project's *Webhook* panel in the app. A leaked project secret affects only
  that project; a leaked master secret affects all of them, so rotate it
  (new secret version, then new revision) and re-enter every project's secret
  in GitHub.
- **Validation.** HMAC-SHA256 over the exact raw body, compared in constant
  time. Unsigned or mis-signed deliveries get 401, malformed ones 400,
  non-JSON 415, and 503 if the secret is unset.
- **Retries and deduplication.**
  - GitHub does not redeliver failed deliveries automatically; a maintainer
    can press *Redeliver*.
  - Deliveries are keyed by `X-GitHub-Delivery`. A repeat of a processed
    delivery answers `duplicate`; a delivery that FAILED is processed again.
  - The same release under a new delivery id maps to the existing event, so a
    commitment triggers once.
  - GitHub expects an answer within 10 s; a cold start was under 1 s locally.
- **Verification.** A signature alone never marks an event VERIFIED. The
  release is checked against GitHub's API (`docs/event-adapter.md`).

### Blockchain

| | Local Hardhat (tests and demo) | Polygon Amoy (production target) |
| --- | --- | --- |
| Chain id | 31337 | 80002 |
| Contracts | Deployed per test run from build artifacts | **Not deployed.** Needs Stage G and approval (`docs/amoy-deployment.md`) |
| Keys | Hardhat's public development keys, only in `frontend/e2e/*.mjs` and test code. Excluded from the build context and the image (verified) | Testnet keys created by you, stored only in Secret Manager |
| In the Cloud Run config | — | Off: `BLOCKCHAIN_ENABLED=false` |

Enabling chain mode later, after Amoy has been deployed and verified:

1. Create `nexora-oracle-key` and `nexora-relayer-key`. They must be two
   different keys: the oracle holds `TRIGGER_ROLE` only, and the relayer
   holds no role and only test POL for gas. Create `nexora-chain-rpc-url` if
   the RPC URL embeds an API key. Never create `FAUCET_PRIVATE_KEY` from the
   contract admin key.
2. Add the public variables `BLOCKCHAIN_ENABLED=true`,
   `COMMITMENT_REGISTRY_ADDRESS`, `ESCROW_MANAGER_ADDRESS`,
   `TEST_TOKEN_ADDRESS` and `CHAIN_START_BLOCK` from
   `blockchain/deployments/amoy.json`.
3. The listener and relayer are background loops. They need **instance-based
   billing** (`cpu-throttling: "false"`) and **exactly one instance**
   (`minScale: "1"`, `maxScale: "1"`).
   - With request-based billing, the loops only run while requests are in
     flight.
   - Two instances would share one relayer key and race on nonces. The
     database stops double recording, but not nonce collisions.
   - Cost: see §8.

## 7. Commands, in order

Run these from the repository root on your own machine, with the Google Cloud
CLI installed and signed in.

**Approval.** Each step marked **[billable]** creates a resource that can be
charged for. Do not run any step until it has been approved. Step 7.8,
migrations, needs its own explicit approval.

### 7.1 Variables (local only)

```bash
export PROJECT_ID=YOUR_PROJECT_ID
export REGION=asia-south1
export INSTANCE=nexora-pg
export SA=nexora-run@${PROJECT_ID}.iam.gserviceaccount.com
export TAG=$(git rev-parse --short HEAD)
export IMAGE=${REGION}-docker.pkg.dev/${PROJECT_ID}/nexora/nexora:${TAG}
export CONNECTION=${PROJECT_ID}:${REGION}:${INSTANCE}
```

### 7.2 Project and billing (account changes: approval required)

Create the project and link a billing account:

```bash
gcloud auth login
gcloud projects create "$PROJECT_ID"
gcloud billing accounts list
gcloud billing projects link "$PROJECT_ID" --billing-account=BILLING_ACCOUNT_ID
```

Set the CLI defaults and read the project number:

```bash
gcloud config set project "$PROJECT_ID"
gcloud config set run/region "$REGION"
export PROJECT_NUMBER=$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')
```

Recommended: a budget alert. It only notifies; it does **not** cap spending.

```bash
gcloud services enable billingbudgets.googleapis.com
gcloud billing budgets create --billing-account=BILLING_ACCOUNT_ID --display-name="nexora" \
  --budget-amount=20USD --threshold-rule=percent=0.5 --threshold-rule=percent=0.9 --threshold-rule=percent=1.0
```

### 7.3 APIs

```bash
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
  secretmanager.googleapis.com sqladmin.googleapis.com iam.googleapis.com
```

### 7.4 Artifact Registry [billable: storage beyond 0.5 GB]

```bash
gcloud artifacts repositories create nexora --repository-format=docker --location="$REGION"
gcloud artifacts repositories set-cleanup-policies nexora --location="$REGION" \
  --policy=deploy/cloud-run/artifact-cleanup-policy.json
```

The clean-up policy keeps the 5 newest images and deletes older ones after 30
days. To preview it first, add `--dry-run`.

### 7.5 Cloud SQL [billable: charged every second it runs]

Create the instance and the database:

```bash
gcloud sql instances create "$INSTANCE" --database-version=POSTGRES_16 --edition=enterprise \
  --tier=db-f1-micro --region="$REGION" --storage-type=SSD --storage-size=10 --storage-auto-increase \
  --availability-type=zonal --backup-start-time=20:30 --deletion-protection
gcloud sql databases create nexora --instance="$INSTANCE"
```

Create the database user with a generated password, and store the
connection string as a secret. The password stays in a shell variable, is
never printed, and is unset at the end:

```bash
DB_PASSWORD=$(openssl rand -hex 24)
gcloud sql users create nexora --instance="$INSTANCE" --password="$DB_PASSWORD"
printf 'postgresql://nexora:%s@localhost/nexora?host=/cloudsql/%s' "$DB_PASSWORD" "$CONNECTION" \
  | gcloud secrets create nexora-database-url --replication-policy=user-managed --locations="$REGION" --data-file=-
unset DB_PASSWORD
```

### 7.6 Remaining secrets

```bash
openssl rand -hex 32 | tr -d '\n' | gcloud secrets create nexora-jwt-secret \
  --replication-policy=user-managed --locations="$REGION" --data-file=-
```

```bash
openssl rand -hex 32 | tr -d '\n' | gcloud secrets create nexora-github-webhook-secret \
  --replication-policy=user-managed --locations="$REGION" --data-file=-
```

Optional GitHub token. It is typed into a hidden prompt on your machine:

```bash
read -rs GH_TOKEN_VALUE && printf '%s' "$GH_TOKEN_VALUE" | gcloud secrets create nexora-github-token \
  --replication-policy=user-managed --locations="$REGION" --data-file=- ; unset GH_TOKEN_VALUE
```

### 7.7 Runtime service account

```bash
gcloud iam service-accounts create nexora-run --display-name="NEXORA Cloud Run runtime"
gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:${SA}" --role=roles/cloudsql.client
for s in nexora-database-url nexora-jwt-secret nexora-github-webhook-secret; do
  gcloud secrets add-iam-policy-binding "$s" --member="serviceAccount:${SA}" --role=roles/secretmanager.secretAccessor
done
```

If you created `nexora-github-token`, grant access to it the same way.

### 7.8 Build the image, then migrate (migration: explicit approval only)

Build the image [billable: build minutes beyond the free tier]. The upload
respects `.gcloudignore`:

```bash
gcloud builds submit --region="$REGION" --tag="$IMAGE" .
```

Create the migration job. Creating it runs nothing:

```bash
gcloud run jobs create nexora-migrate --image="$IMAGE" --region="$REGION" --service-account="$SA" \
  --set-cloudsql-instances="$CONNECTION" --set-secrets=DATABASE_URL=nexora-database-url:latest \
  --command=node_modules/.bin/prisma --args=migrate,deploy --max-retries=0 --task-timeout=300
```

Preview: list the pending migrations without applying them.

```bash
gcloud run jobs execute nexora-migrate --region="$REGION" --args=migrate,status --wait
```

Before every migration, take a backup:

```bash
gcloud sql backups create --instance="$INSTANCE"
```

**Only after explicit approval:** apply the migrations.

```bash
gcloud run jobs execute nexora-migrate --region="$REGION" --wait
```

For each later release, point the job at the new image first:

```bash
gcloud run jobs update nexora-migrate --region="$REGION" --image="$IMAGE"
```

### 7.9 Deploy the service [billable]

Fill in the service definition. `service.yaml` is git-ignored:

```bash
sed -e "s/PROJECT_ID/${PROJECT_ID}/g" -e "s/PROJECT_NUMBER/${PROJECT_NUMBER}/g" \
    -e "s/REGION/${REGION}/g" -e "s/IMAGE_TAG/${TAG}/g" \
    deploy/cloud-run/service.example.yaml > deploy/cloud-run/service.yaml
```

Review `deploy/cloud-run/service.yaml`, especially `ADMIN_WALLET_ADDRESSES`.
Then deploy it and allow public access:

```bash
gcloud run services replace deploy/cloud-run/service.yaml --region="$REGION"
gcloud run services add-iam-policy-binding nexora --region="$REGION" --member=allUsers --role=roles/run.invoker
```

If an organisation policy (domain-restricted sharing) refuses `allUsers`, the
service cannot be public in that project. Ask the organisation admin, or use
a project outside the organisation.

### 7.10 Test the public URL

```bash
gcloud run services describe nexora --region="$REGION" --format='value(status.url)'
```

```bash
scripts/cloud-run-smoke.sh "https://nexora-${PROJECT_NUMBER}.${REGION}.run.app"
```

The script sends only GET requests. It checks:

- liveness and readiness;
- the app shell and a client-side route;
- caching of `index.html` and hashed assets;
- 404 and 401 handling, and the security headers;
- that CORS allows only the service's own origin;
- that plain HTTP is redirected or refused.

After that, open the URL in a browser with a wallet and sign in. The wallet
must show the same domain.

### 7.11 Updates, rollback and teardown

- **Update.** Build with a new `TAG`. Update the migration job's image and
  execute it, with approval, if there are new migrations. Then change
  `IMAGE_TAG` in `service.yaml` and run `services replace` again.
- **Updating the base image.** The `Dockerfile` pins `node:22-bookworm-slim`
  by digest. To take Node and Debian security fixes, read the tag's current
  digest (a read-only request, no account needed), put it in `NODE_IMAGE`,
  rebuild and run the tests before deploying:

  ```bash
  curl -sI -H "Accept: application/vnd.oci.image.index.v1+json" \
    https://mirror.gcr.io/v2/library/node/manifests/22-bookworm-slim | grep -i docker-content-digest
  ```
- **Roll back the code:**

  ```bash
  gcloud run services update-traffic nexora --region="$REGION" --to-revisions=PREVIOUS_REVISION=100
  ```

  The schema is not rolled back.
- **Stop all charges.** Delete everything that was created:

  ```bash
  gcloud run services delete nexora --region="$REGION"
  gcloud run jobs delete nexora-migrate --region="$REGION"
  gcloud sql instances patch "$INSTANCE" --no-deletion-protection
  gcloud sql instances delete "$INSTANCE"
  gcloud artifacts repositories delete nexora --location="$REGION"
  gcloud secrets delete nexora-database-url
  gcloud secrets delete nexora-jwt-secret
  gcloud secrets delete nexora-github-webhook-secret
  ```

  If you created `nexora-github-token`, delete it too.

## 8. Estimated cost (estimates, not charges)

These figures come from Google's public pricing pages, read on
5 December 2026, in USD, before tax:

- https://cloud.google.com/run/pricing
- https://cloud.google.com/sql/pricing
- https://cloud.google.com/secret-manager/pricing
- https://cloud.google.com/artifact-registry/pricing
- https://cloud.google.com/build/pricing

Actual charges depend on traffic, region, currency and free-tier use across
your whole billing account. The Google Cloud pricing calculator and your
billing reports are authoritative.

| Item | Published price used | Assumption | Estimate / month |
| --- | --- | --- | --- |
| Cloud Run service, request-based, min 0 | $0.000024 / vCPU-s, $0.0000025 / GiB-s, $0.40 / million requests. Free each month: 180,000 vCPU-s, 360,000 GiB-s, 2 million requests | Demo traffic, ~20 h of billed instance time, 1 vCPU / 0.5 GiB | **$0** (inside the free tier) |
| Keeping 1 instance warm (min 1) | Idle rate $0.0000025 / vCPU-s and / GiB-s | Whole month | ≈ $9.72 before the free tier (≈ $0.32 per day) |
| Cloud SQL `db-f1-micro` | $0.0105 / hour (us-central1 as published; **Mumbai not verified**) | 730 h | ≈ $7.67 |
| Cloud SQL `db-g1-small` (alternative) | $0.035 / hour (us-central1) | 730 h | ≈ $25.55 |
| Cloud SQL SSD storage | $0.000232877 / GiB-hour | 10 GiB | ≈ $1.70 |
| Cloud SQL backups | $0.000109589 / GiB-hour | ~1 GiB used | ≈ $0.08 |
| Secret Manager | 6 active versions and 10,000 accesses free; then $0.000082192 / version-hour (≈ $0.06 / month) and $0.03 / 10,000 accesses | 3–4 secrets | **$0** |
| Artifact Registry | 0.5 GB free; then $0.000136986 / GiB-hour (≈ $0.10 / GiB-month) | ~181 MB per image compressed, 5 kept, shared layers | ≈ $0–0.10 |
| Cloud Build | 2,500 free build-minutes / month (e2-standard-2); then $0.006 / minute | a few builds | **$0** |
| **Total, off-chain demo** (min 0, `db-f1-micro`) | | | **≈ $9.50 / month**, almost all of it Cloud SQL |
| *Later: chain mode* (instance-based, 1 instance always on) | $0.000018 / vCPU-s, $0.000002 / GiB-s; free: 240,000 vCPU-s, 450,000 GiB-s | 1 vCPU / 0.5 GiB, whole month | ≈ $44 extra |

Not included:

- internet egress, charged at Google Cloud networking rates; small for this
  app;
- a load balancer or Cloud Armor for a custom domain;
- an HA (regional) database, which doubles the instance price;
- taxes.

Google's free-trial credits for new accounts may cover these amounts. That
was not checked here.

## 9. Security risks and mitigations

| Risk | Mitigation in place | Still open |
| --- | --- | --- |
| Migrations applied by accident | The image no longer migrates on start; a separate job is executed by hand | — |
| Secrets in the image, logs or Git | No `.env` in the image or Git; secrets from Secret Manager; values validated without echoing | Rotate by adding a version, then deploying a new revision |
| Public service (`allUsers`) | JWT on every non-public route; CORS limited to the exact origin; webhooks signed per project; per-IP rate limit on the whole API (600/min) and sign-in (20/min) | Limits are counted in memory per instance (up to 3× with max instances 3) and per IP, so a distributed flood is not stopped. Cloud Armor would add protection at extra cost |
| Cross-site scripting | Strict CSP (`script-src 'self'`, no inline script or style, `frame-ancestors 'none'`), HSTS over HTTPS, `nosniff`; React escapes output | The access token is in `sessionStorage`, so any XSS that slipped through could read it for the rest of that tab's session |
| Shared-core database without an SLA, zonal, small `max_connections` | Bounded pool, max instances, daily backups, deletion protection | Use a dedicated-core or HA tier for anything beyond a demo |
| Cloud SQL public IP | Only the IAM-authorised connector connects; no authorised networks | Private IP needs a VPC connector (extra cost) |
| GitHub webhook secrets | Per-project derived secrets, rotatable per project by its maintainers; an unregistered repository and a bad signature get the same 401; a forged event still has to pass GitHub API verification to count as VERIFIED | Whoever holds the master secret can compute every project secret; rotating the master means re-entering every project's secret in GitHub |
| Hot wallets in chain mode | Oracle and relayer must differ; relayer holds no role; faucet only on test chains | Stage G; testnet-only funds |
| Dependency advisories | `ws` 8.23.1 and `effect` 3.22.6 forced through npm `overrides` (patched releases of the same major version); `npm audit` reports 0 for backend and frontend, production and dev; a unit test fails if a vulnerable copy returns | The Hardhat toolchain (`blockchain/`, never in the image) still reports dev-only advisories whose fixes need major upgrades of Hardhat's own dependencies |
| Base image | Official `node:22-bookworm-slim`, pinned by digest | Security updates arrive only when someone updates the digest (§7.11) |

## 10. Remaining blockers before a real deployment

1. A Google Cloud project with **billing enabled**. That is your decision and
   your action; nothing here creates it.
2. Your approval for each billable step in §7, and separately for
   **executing the migration job**.
3. Your own decisions on:
   - the region;
   - the admin wallet list (`ADMIN_WALLET_ADDRESSES`);
   - whether to create a GitHub token;
   - the Cloud SQL tier.
4. An organisation policy may forbid `allUsers` on Cloud Run. If it does, the
   app cannot be public in that project.
5. After deploying, read the Cloud SQL `max_connections` value and keep
   instances × pool within it.
6. GitHub webhooks must be configured per project, with each project's
   secret, after the service URL exists.
7. Chain mode stays off until Polygon Amoy is deployed and verified
   (Stage G, separate approval).
