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
      POLYGON_AMOY_RPC_URL: undefined,
      CHAIN_ID: 80002,
      JWT_SECRET: SECRET,
      JWT_EXPIRES_IN_SECONDS: 43200,
      AUTH_NONCE_TTL_SECONDS: 300,
      ADMIN_WALLET_ADDRESSES: [],
      GITHUB_API_URL: 'https://api.github.com',
      GITHUB_TOKEN: undefined,
      GITHUB_TIMEOUT_MS: 5000,
      RISK_EVENT_WINDOW_DAYS: 90,
      AUTH_DOMAIN: 'localhost:5173',
      AUTH_URI: 'http://localhost:5173',
      AUTH_RATE_LIMIT_PER_MINUTE: 20,
      TRUST_PROXY: false,
    });
  });

  it('rejects wildcard or malformed CORS origins', () => {
    expect(() => validateEnv({ JWT_SECRET: SECRET, CORS_ORIGINS: '*' })).toThrow();
    expect(() => validateEnv({ JWT_SECRET: SECRET, CORS_ORIGINS: 'https://*.example.com' })).toThrow();
  });

  it('derives the sign-in domain from the first CORS origin', () => {
    const env = validateEnv({ JWT_SECRET: SECRET, CORS_ORIGINS: 'https://app.example.com/' });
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
    expect(() =>
      validateEnv({ JWT_SECRET: SECRET, NODE_ENV: 'staging' }),
    ).toThrow(/NODE_ENV/);
    expect(() =>
      validateEnv({ JWT_SECRET: SECRET, ADMIN_WALLET_ADDRESSES: '0x123' }),
    ).toThrow(/ADMIN_WALLET_ADDRESSES/);
  });
});
