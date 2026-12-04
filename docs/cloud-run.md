# Deploying NEXORA to Google Cloud Run

One container serves both the app and the API (`/api`) on the same URL. The
root `Dockerfile` builds the frontend and the backend; at start-up the
container applies pending database migrations, then starts the server. On-chain
features stay off (`BLOCKCHAIN_ENABLED` is not set). The off-chain workflow
works fully.

Tested locally: the image builds, applies all migrations to an empty
database, serves the app with client-side routes, and passes the 12-step
browser workflow (`frontend/e2e/workflows.mjs`) against the container.

## 1. A PostgreSQL database

Any PostgreSQL 14+ reachable from the internet works. The quickest free
option is [Neon](https://neon.tech):

1. Create a project.
2. Copy the connection string (`postgresql://…?sslmode=require`).
3. Remove `&channel_binding=require` from the string if it's there.

## 2. Google Cloud set-up (once)

Install the CLI (`brew install --cask google-cloud-sdk` on macOS), then:

```bash
gcloud auth login
gcloud config set project YOUR_PROJECT_ID
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com
```

Store the two secrets in Secret Manager, not in the command line or the repository:

```bash
printf '%s' 'PASTE_THE_DATABASE_URL' | gcloud secrets create nexora-database-url --data-file=-
```

```bash
openssl rand -hex 32 | tr -d '\n' | gcloud secrets create nexora-jwt-secret --data-file=-
```

Allow Cloud Run's runtime account to read them:

```bash
PROJECT_NUMBER=$(gcloud projects describe $(gcloud config get-value project) --format='value(projectNumber)')
gcloud projects add-iam-policy-binding $(gcloud config get-value project) \
  --member="serviceAccount:${PROJECT_NUMBER}-compute@developer.gserviceaccount.com" \
  --role=roles/secretmanager.secretAccessor
```

## 3. Deploy

From the repository root. The service URL is predictable
(`https://SERVICE-PROJECT_NUMBER.REGION.run.app`). The sign-in message
names that domain, and CORS allows only it:

```bash
REGION=asia-south1
PROJECT_NUMBER=$(gcloud projects describe $(gcloud config get-value project) --format='value(projectNumber)')
gcloud run deploy nexora --source . --region $REGION --allow-unauthenticated \
  --set-secrets DATABASE_URL=nexora-database-url:latest,JWT_SECRET=nexora-jwt-secret:latest \
  --set-env-vars CORS_ORIGINS=https://nexora-${PROJECT_NUMBER}.${REGION}.run.app
```

The first build takes a few minutes. When it finishes, open the printed
service URL. Check `…/api/health`, which should return status 200.

If the printed URL differs from `https://nexora-PROJECT_NUMBER.REGION.run.app`,
set `CORS_ORIGINS` to the printed URL:

```bash
gcloud run services update nexora --region $REGION --update-env-vars CORS_ORIGINS=PRINTED_URL
```

## Notes

- `TRUST_PROXY=true` is set in the image: Cloud Run is the single trusted
  proxy, so per-IP rate limits see real client addresses.
- With the default of zero minimum instances, the first request after an idle
  period takes a few seconds (cold start).
- To enable on-chain features, add the `CHAIN_*` settings from
  `docs/environment.md`, with keys as Secret Manager secrets. Do this only
  after the Amoy deployment in `docs/amoy-deployment.md` has been verified.
