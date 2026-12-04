import { validateEnv } from './env.validation.js';

describe('validateEnv', () => {
  it('applies defaults when optional values are absent', () => {
    const env = validateEnv({});
    expect(env).toEqual({
      NODE_ENV: 'development',
      PORT: 4000,
      API_PREFIX: 'api',
      CORS_ORIGINS: ['http://localhost:5173'],
      DATABASE_URL: undefined,
      POLYGON_AMOY_RPC_URL: undefined,
      CHAIN_ID: 80002,
    });
  });

  it('parses provided values', () => {
    const env = validateEnv({
      NODE_ENV: 'production',
      PORT: '8080',
      API_PREFIX: '/v1/',
      CORS_ORIGINS: 'https://a.example, https://b.example',
      DATABASE_URL: 'postgresql://user:pass@localhost:5432/nexora',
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
  });

  it('rejects an invalid port', () => {
    expect(() => validateEnv({ PORT: 'abc' })).toThrow(/PORT/);
  });

  it('rejects a non-PostgreSQL database URL', () => {
    expect(() => validateEnv({ DATABASE_URL: 'mysql://localhost/db' })).toThrow(
      /DATABASE_URL/,
    );
  });

  it('rejects an unknown NODE_ENV', () => {
    expect(() => validateEnv({ NODE_ENV: 'staging' })).toThrow(/NODE_ENV/);
  });
});
