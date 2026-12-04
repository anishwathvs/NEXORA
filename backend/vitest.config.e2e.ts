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
    },
    // Suites share one database; run files one at a time.
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 60000,
  },
});
