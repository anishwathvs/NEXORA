# NEXORA — Backend

NestJS 12 REST API (ESM, TypeScript) with Prisma 7 and PostgreSQL.

```bash
cp .env.example .env      # set JWT_SECRET (required) and DATABASE_URL
npm install               # also runs `prisma generate`
npm run prisma:deploy     # apply migrations to DATABASE_URL
npm run start:dev         # http://localhost:4000/api
```

Endpoints: [`../docs/api.md`](../docs/api.md). Data model:
[`../docs/data-model.md`](../docs/data-model.md).

### Tests

```bash
npm test                                  # unit tests (no database)
TEST_DATABASE_URL=postgresql://USER:PASSWORD@localhost:5432/nexora_test npm run test:e2e
```

The e2e suites migrate and **truncate** `TEST_DATABASE_URL`; its database name
must contain `test`. Without it, database-backed suites are skipped with a
warning. `test/blockchain.e2e-spec.ts` also starts a Hardhat node (port 8547)
and deploys the contracts from `../blockchain/artifacts`, so run
`npx hardhat compile` in `blockchain/` first.

| Script | Purpose |
| --- | --- |
| `start:dev` | Run with watch mode |
| `build` / `start:prod` | Compile to `dist/` and run it |
| `test` / `test:e2e` | Vitest unit and end-to-end tests |
| `lint` / `format` / `typecheck` | Oxlint, Prettier, `tsc --noEmit` |
| `prisma:generate` | Generate the Prisma client into `src/generated/prisma` |
| `prisma:validate` | Validate `prisma/schema.prisma` |
| `prisma:migrate` | Create and apply a migration (`prisma migrate dev`, needs `DATABASE_URL`) |
| `prisma:deploy` | Apply pending migrations (`prisma migrate deploy`) |

## Layout

```
src/
  main.ts                 bootstrap: global prefix, CORS, shutdown hooks
  app.module.ts           root module
  config/                 environment validation
  common/auth/            JWT + roles guards, @Public/@Roles/@CurrentUser
  common/audit/           AuditService (append-only audit trail) + GET /audit
  common/http/            exception filter, BigInt-safe serialisation
  common/validation/      shared Zod schemas (uuid, address, amount, paging)
  prisma/                 PrismaService (global), owns the PrismaClient
  health/                 GET /api/health — API + database status (public)
  modules/                domain modules (one folder per bounded context)
  modules/blockchain/     chain checks, log listener, event handlers, registration
                          verifier, event verification, oracle/relayer, faucet
  generated/prisma/       generated Prisma client (git-ignored)
prisma/schema.prisma      data model
prisma/migrations/        SQL migrations (incl. CHECK constraints)
test/                     e2e suites (acceptance workflow, health, blockchain on Hardhat)
prisma.config.ts          Prisma CLI config (schema path, migrations, DATABASE_URL)
```

The API boots without a database. `GET /api/health` returns `status: "ok"` only
when PostgreSQL is configured **and** reachable; otherwise `"degraded"` with the
reason. See [`../docs/architecture.md`](../docs/architecture.md).
