import 'dotenv/config';
import { defineConfig } from 'prisma/config';

// Prisma CLI configuration. DATABASE_URL is read from backend/.env
// (see backend/.env.example). Commands that do not touch the database
// (generate, validate, format) work without it.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    url: process.env['DATABASE_URL'],
  },
});
