# NEXORA single-container image (Cloud Run): the NestJS API also serves the
# built frontend, so the app and /api share one origin.
#
#   docker build -t nexora .
#   docker run -p 8080:8080 -e PORT=8080 -e DATABASE_URL=... -e JWT_SECRET=... \
#     -e CORS_ORIGINS=http://localhost:8080 nexora
#
# No secrets are baked in: every setting comes from the runtime environment.

FROM mirror.gcr.io/library/node:22-bookworm-slim AS build
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json frontend/
RUN npm --prefix frontend ci --no-audit --no-fund
COPY backend/package.json backend/package-lock.json backend/prisma.config.ts backend/
COPY backend/prisma backend/prisma
RUN npm --prefix backend ci --no-audit --no-fund
COPY frontend frontend
COPY backend backend
RUN npm --prefix frontend run build && npm --prefix backend run build

FROM mirror.gcr.io/library/node:22-bookworm-slim
ENV NODE_ENV=production \
    PORT=8080 \
    STATIC_DIR=/app/frontend/dist \
    TRUST_PROXY=true
WORKDIR /app/backend
COPY --from=build /app/backend/package.json /app/backend/prisma.config.ts ./
COPY --from=build /app/backend/node_modules ./node_modules
COPY --from=build /app/backend/prisma ./prisma
COPY --from=build /app/backend/dist ./dist
COPY --from=build /app/frontend/dist /app/frontend/dist
USER node
EXPOSE 8080
# Apply pending migrations, then start. Migrations are idempotent.
CMD ["sh", "-c", "node_modules/.bin/prisma migrate deploy && exec node dist/main"]
