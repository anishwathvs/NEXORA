import { defineConfig } from 'vitest/config';


export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    globalSetup: ['./test/global-setup.ts'],
    // Configuration is validated when AppModule is imported, so the test
    // environment is fixed here rather than inside the suites.
    env: {
      NODE_ENV: 'test',
      JWT_SECRET: 'e2e-test-secret-0123456789abcdef0123456789abcdef',
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? '',
      ADMIN_WALLET_ADDRESSES: '0x5d5c99edf529335160ff180fa141dd4967fc00d2',
      CHAIN_ID: '80002',
      CORS_ORIGINS: 'http://localhost:5173',
      // High enough for the suites; the rate-limit suite builds its own app.
      AUTH_RATE_LIMIT_PER_MINUTE: '1000',
      API_RATE_LIMIT_PER_MINUTE: '100000',
      // Test-only master secret for GitHub webhook signatures.
      GITHUB_WEBHOOK_SECRET: 'e2e-webhook-master-0123456789abcdef0123456789',
    },
    // Suites share one database; run files one at a time.
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 60000,
  },
});
