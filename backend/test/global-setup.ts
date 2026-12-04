import { execFileSync } from 'node:child_process';

/**
 * Applies migrations to the test database before the e2e suites run.
 * Database suites are skipped when TEST_DATABASE_URL is not set. To protect
 * real data, the database name must contain "test" (the suites truncate it).
 */
export default function setup(): void {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    console.warn(
      '\n[e2e] TEST_DATABASE_URL is not set: database-backed e2e suites will be SKIPPED.\n',
    );
    return;
  }
  const dbName = new URL(url).pathname.replace(/^\//, '');
  if (!/test/i.test(dbName)) {
    throw new Error(
      `Refusing to run e2e tests against "${dbName}": TEST_DATABASE_URL must point to a database whose name contains "test".`,
    );
  }
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: url },
  });
}
