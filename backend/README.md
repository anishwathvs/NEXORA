# NEXORA — Backend

NestJS 12 REST API (ESM, TypeScript) with Prisma 7 and PostgreSQL.

```bash
cp .env.example .env      # then set DATABASE_URL when PostgreSQL is available
npm install               # also runs `prisma generate`
npm run start:dev         # http://localhost:4000/api
```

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
  prisma/                 PrismaService (global), owns the PrismaClient
  health/                 GET /api/health — API + database status
  modules/                domain modules (one folder per bounded context)
  generated/prisma/       generated Prisma client (git-ignored)
prisma/schema.prisma      data model
prisma.config.ts          Prisma CLI config (schema path, migrations, DATABASE_URL)
```

The API boots without a database. `GET /api/health` returns `status: "ok"` only
when PostgreSQL is configured **and** reachable; otherwise `"degraded"` with the
reason. See [`../docs/architecture.md`](../docs/architecture.md).
