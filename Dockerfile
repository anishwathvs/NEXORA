# NEXORA single-container image (Cloud Run): the NestJS API also serves the
# built frontend, so the app and /api share one origin.
#
#   docker build -t nexora .
#   docker run -p 8080:8080 -e DATABASE_URL=... -e JWT_SECRET=... \
#     -e CORS_ORIGINS=http://localhost:8080 nexora
#
# No secrets are baked in: every setting comes from the runtime environment
# (on Cloud Run, from Secret Manager). The image never runs database
# migrations by itself. They are a separate, explicit step that runs the same
# image with a different command (docs/cloud-run.md, "Migrations"):
#
#   node_modules/.bin/prisma migrate deploy

# Base image pinned by digest (the multi-arch index of node:22-bookworm-slim
# on 2026-12-05), so a rebuild uses exactly the image that was tested. To take
# Node and Debian security updates, look up the tag's current digest and
# change it here (docs/cloud-run.md, "Updating the base image").
ARG NODE_IMAGE=mirror.gcr.io/library/node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb

FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json frontend/
RUN npm --prefix frontend ci --no-audit --no-fund
COPY backend/package.json backend/package-lock.json backend/prisma.config.ts backend/
COPY backend/prisma backend/prisma
RUN npm --prefix backend ci --no-audit --no-fund
COPY frontend frontend
COPY backend backend
# Production builds only (vite build, nest build), then drop the dev
# dependencies: no compiler, test runner or dev server reaches the runtime image.
RUN npm --prefix frontend run build \
  && npm --prefix backend run build \
  && npm --prefix backend prune --omit=dev --no-audit --no-fund

FROM ${NODE_IMAGE}
ENV NODE_ENV=production \
    PORT=8080 \
    STATIC_DIR=/app/frontend/dist \
    TRUST_PROXY=true \
    LOG_FORMAT=json
WORKDIR /app/backend
COPY --from=build /app/backend/package.json /app/backend/prisma.config.ts ./
COPY --from=build /app/backend/node_modules ./node_modules
COPY --from=build /app/backend/prisma ./prisma
COPY --from=build /app/backend/dist ./dist
COPY --from=build /app/frontend/dist /app/frontend/dist
# Files stay root-owned and read-only to the process.
USER node
EXPOSE 8080
# Node is PID 1 and receives Cloud Run's SIGTERM directly: Nest's shutdown
# hooks stop the chain scheduler and close the database pool.
CMD ["node", "dist/main.js"]
