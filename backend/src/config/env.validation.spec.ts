import { validateEnv } from './env.validation.js';

const SECRET = 'x'.repeat(32);

describe('validateEnv', () => {
  it('applies defaults when optional values are absent', () => {
    const env = validateEnv({ JWT_SECRET: SECRET });
    expect(env).toEqual({
      NODE_ENV: 'development',
      PORT: 4000,
      API_PREFIX: 'api',
      CORS_ORIGINS: ['http://localhost:5173'],
      DATABASE_URL: undefined,
      DATABASE_POOL_MAX: 10,
      POLYGON_AMOY_RPC_URL: undefined,
      CHAIN_ID: 80002,
      JWT_SECRET: SECRET,
      JWT_EXPIRES_IN_SECONDS: 43200,
      AUTH_NONCE_TTL_SECONDS: 300,
      ADMIN_WALLET_ADDRESSES: [],
      GITHUB_API_URL: 'https://api.github.com',
      GITHUB_TOKEN: undefined,
      GITHUB_TIMEOUT_MS: 5000,
      GITHUB_REQUIRE_REPOSITORY: false,
      RISK_EVENT_WINDOW_DAYS: 90,
      AUTH_DOMAIN: 'localhost:5173',
      AUTH_URI: 'http://localhost:5173',
      AUTH_RATE_LIMIT_PER_MINUTE: 20,
      API_RATE_LIMIT_PER_MINUTE: 600,
      TRUST_PROXY: false,
      CHAIN: expect.objectContaining({ enabled: false, chainId: 80002 }),
    });
  });

  describe('blockchain settings', () => {
    const KEY = `0x${'11'.repeat(32)}`;
    const ADDR_A = `0x${'aa'.repeat(20)}`;
    const ADDR_B = `0x${'bb'.repeat(20)}`;
    const enabled = {
      JWT_SECRET: SECRET,
      BLOCKCHAIN_ENABLED: 'true',
      CHAIN_RPC_URL: 'http://127.0.0.1:8545',
      COMMITMENT_REGISTRY_ADDRESS: ADDR_A,
      ESCROW_MANAGER_ADDRESS: ADDR_B.toUpperCase().replace('0X', '0x'),
    };

    it('is disabled by default with safe defaults', () => {
      const { CHAIN } = validateEnv({ JWT_SECRET: SECRET });
      expect(CHAIN).toMatchObject({
        enabled: false,
        finality: 'finalized',
        pollIntervalMs: 15000,
        startBlock: 0,
        explorerUrl: 'https://amoy.polygonscan.com',
      });
      expect(CHAIN.oraclePrivateKey).toBeUndefined();
    });

    it('requires RPC and contract addresses when enabled, and lower-cases addresses', () => {
      expect(() =>
        validateEnv({ JWT_SECRET: SECRET, BLOCKCHAIN_ENABLED: 'true' }),
      ).toThrow(
        /CHAIN_RPC_URL, COMMITMENT_REGISTRY_ADDRESS, ESCROW_MANAGER_ADDRESS/,
      );
      const { CHAIN } = validateEnv({
        ...enabled,
        CHAIN_FINALITY: '3',
        CHAIN_START_BLOCK: '42',
      });
      expect(CHAIN).toMatchObject({
        enabled: true,
        escrowAddress: ADDR_B,
        finality: 3,
        startBlock: 42,
      });
    });

    it('rejects malformed values without echoing secrets', () => {
      expect(() =>
        validateEnv({
          ...enabled,
          COMMITMENT_REGISTRY_ADDRESS: `0x${'0'.repeat(40)}`,
        }),
      ).toThrow(/non-zero/);
      expect(() =>
        validateEnv({ ...enabled, ESCROW_MANAGER_ADDRESS: ADDR_A }),
      ).toThrow(/must differ/);
      expect(() => validateEnv({ ...enabled, CHAIN_FINALITY: 'soon' })).toThrow(
        /CHAIN_FINALITY/,
      );
      expect(() =>
        validateEnv({ ...enabled, CHAIN_RPC_URL: 'ftp://x' }),
      ).toThrow(/CHAIN_RPC_URL/);
      let message = '';
      try {
        validateEnv({ ...enabled, RELAYER_PRIVATE_KEY: 'secret-value-123' });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toMatch(/RELAYER_PRIVATE_KEY/);
      expect(message).not.toContain('secret-value-123');
    });

    it('refuses the same oracle and relayer key in production', () => {
      const keys = { ORACLE_PRIVATE_KEY: KEY, RELAYER_PRIVATE_KEY: KEY };
      expect(() =>
        validateEnv({ ...enabled, ...keys, NODE_ENV: 'production' }),
      ).toThrow(/different keys/);
      expect(validateEnv({ ...enabled, ...keys }).CHAIN.relayerPrivateKey).toBe(
        KEY,
      );
    });

    it('keeps the simulated on-chain trigger off by default', () => {
      expect(
        validateEnv({ JWT_SECRET: SECRET }).CHAIN.allowSimulatedTrigger,
      ).toBe(false);
      expect(validateEnv(enabled).CHAIN.allowSimulatedTrigger).toBe(false);
    });

    it('allows the simulated on-chain trigger only on test chains outside production', () => {
      const on = { ...enabled, ALLOW_SIMULATED_ONCHAIN_TRIGGER: 'true' };
      for (const id of ['31337', '80002'])
        expect(
          validateEnv({ ...on, CHAIN_ID: id }).CHAIN.allowSimulatedTrigger,
        ).toBe(true);
      // Mainnets (Polygon, Ethereum) are refused.
      for (const id of ['137', '1'])
        expect(() => validateEnv({ ...on, CHAIN_ID: id })).toThrow(
          /test chains/,
        );
      expect(() =>
        validateEnv({
          ...on,
          CHAIN_ID: '31337',
          NODE_ENV: 'production',
          CORS_ORIGINS: 'https://nexora.example',
        }),
      ).toThrow(/not allowed in production/);
      expect(() =>
        validateEnv({ ...on, ALLOW_SIMULATED_ONCHAIN_TRIGGER: 'yes' }),
      ).toThrow(/must be "true" or "false"/);
    });

    it('allows the faucet only on test chains', () => {
      expect(() =>
        validateEnv({ ...enabled, CHAIN_ID: '137', FAUCET_PRIVATE_KEY: KEY }),
      ).toThrow(/test chains/);
      expect(
        validateEnv({ ...enabled, CHAIN_ID: '31337', FAUCET_PRIVATE_KEY: KEY })
          .CHAIN.faucetPrivateKey,
      ).toBe(KEY);
    });
  });

  it('rejects wildcard or malformed CORS origins', () => {
    expect(() =>
      validateEnv({ JWT_SECRET: SECRET, CORS_ORIGINS: '*' }),
    ).toThrow();
    expect(() =>
      validateEnv({
        JWT_SECRET: SECRET,
        CORS_ORIGINS: 'https://*.example.com',
      }),
    ).toThrow();
  });

  it('derives the sign-in domain from the first CORS origin', () => {
    const env = validateEnv({
      JWT_SECRET: SECRET,
      CORS_ORIGINS: 'https://app.example.com/',
    });
    expect(env.AUTH_URI).toBe('https://app.example.com');
    expect(env.AUTH_DOMAIN).toBe('app.example.com');
  });

  it('parses provided values', () => {
    const env = validateEnv({
      JWT_SECRET: SECRET,
      NODE_ENV: 'production',
      PORT: '8080',
      API_PREFIX: '/v1/',
      CORS_ORIGINS: 'https://a.example, https://b.example',
      DATABASE_URL: 'postgresql://user:pass@localhost:5432/nexora',
      ADMIN_WALLET_ADDRESSES: '0xAbCdEf0123456789abcdef0123456789ABCDEF01',
      GITHUB_API_URL: 'https://github.example/api/v3/',
    });
    expect(env.PORT).toBe(8080);
    expect(env.API_PREFIX).toBe('v1');
    expect(env.CORS_ORIGINS).toEqual([
      'https://a.example',
      'https://b.example',
    ]);
    expect(env.DATABASE_URL).toBe(
      'postgresql://user:pass@localhost:5432/nexora',
    );
    expect(env.ADMIN_WALLET_ADDRESSES).toEqual([
      '0xabcdef0123456789abcdef0123456789abcdef01',
    ]);
    expect(env.GITHUB_API_URL).toBe('https://github.example/api/v3');
  });

  it('requires a strong JWT secret', () => {
    expect(() => validateEnv({})).toThrow(/JWT_SECRET/);
    expect(() => validateEnv({ JWT_SECRET: 'short' })).toThrow(/JWT_SECRET/);
  });

  it('rejects invalid values', () => {
    expect(() => validateEnv({ JWT_SECRET: SECRET, PORT: 'abc' })).toThrow(
      /PORT/,
    );
    expect(() =>
      validateEnv({ JWT_SECRET: SECRET, DATABASE_URL: 'mysql://localhost/db' }),
    ).toThrow(/DATABASE_URL/);
    for (const DATABASE_POOL_MAX of ['0', '101', 'ten'])
      expect(() =>
        validateEnv({ JWT_SECRET: SECRET, DATABASE_POOL_MAX }),
      ).toThrow(/DATABASE_POOL_MAX/);
    expect(
      validateEnv({ JWT_SECRET: SECRET, DATABASE_POOL_MAX: '4' })
        .DATABASE_POOL_MAX,
    ).toBe(4);
    expect(() =>
      validateEnv({ JWT_SECRET: SECRET, NODE_ENV: 'staging' }),
    ).toThrow(/NODE_ENV/);
    expect(() =>
      validateEnv({ JWT_SECRET: SECRET, ADMIN_WALLET_ADDRESSES: '0x123' }),
    ).toThrow(/ADMIN_WALLET_ADDRESSES/);
  });
});
