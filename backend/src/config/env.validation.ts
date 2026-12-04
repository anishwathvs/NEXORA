/**
 * Runtime validation for backend environment variables.
 *
 * Only values required to boot the HTTP server are mandatory (JWT_SECRET is
 * required because every non-public route is authenticated). DATABASE_URL is
 * optional at boot so the API can start before PostgreSQL is provisioned; the
 * health endpoint reports whether the database is configured and reachable.
 */
export type NodeEnv = 'development' | 'test' | 'production';

export interface EnvironmentVariables {
  NODE_ENV: NodeEnv;
  PORT: number;
  API_PREFIX: string;
  CORS_ORIGINS: string[];
  DATABASE_URL?: string;
  POLYGON_AMOY_RPC_URL?: string;
  CHAIN_ID: number;
  JWT_SECRET: string;
  JWT_EXPIRES_IN_SECONDS: number;
  AUTH_NONCE_TTL_SECONDS: number;
  ADMIN_WALLET_ADDRESSES: string[];
  GITHUB_API_URL: string;
  GITHUB_TOKEN?: string;
  GITHUB_TIMEOUT_MS: number;
  RISK_EVENT_WINDOW_DAYS: number;
  AUTH_DOMAIN: string;
  AUTH_URI: string;
  AUTH_RATE_LIMIT_PER_MINUTE: number;
  TRUST_PROXY: boolean;
}

const NODE_ENVS: readonly NodeEnv[] = ['development', 'test', 'production'];

function parsePort(raw: unknown, name: string, fallback: number): number {
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(
      `${name} must be an integer between 1 and 65535 (received ${JSON.stringify(raw)})`,
    );
  }
  return value;
}

function parsePositiveInt(
  raw: unknown,
  name: string,
  fallback: number,
): number {
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(
      `${name} must be a positive integer (received ${JSON.stringify(raw)})`,
    );
  }
  return value;
}

function optionalString(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed === '' ? undefined : trimmed;
}

export function validateEnv(
  config: Record<string, unknown>,
): EnvironmentVariables {
  const nodeEnv = (optionalString(config.NODE_ENV) ?? 'development') as NodeEnv;
  if (!NODE_ENVS.includes(nodeEnv)) {
    throw new Error(
      `NODE_ENV must be one of ${NODE_ENVS.join(', ')} (received "${nodeEnv}")`,
    );
  }

  const databaseUrl = optionalString(config.DATABASE_URL);
  if (databaseUrl && !/^postgres(ql)?:\/\//.test(databaseUrl)) {
    throw new Error(
      'DATABASE_URL must be a PostgreSQL connection string (postgresql://...)',
    );
  }

  const apiPrefix = (optionalString(config.API_PREFIX) ?? 'api').replace(
    /^\/+|\/+$/g,
    '',
  );

  const corsOrigins = (
    optionalString(config.CORS_ORIGINS) ?? 'http://localhost:5173'
  )
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  for (const origin of corsOrigins) {
    // Wildcards would let any site call the API with a user's token.
    if (!/^https?:\/\/[^/*\s]+$/.test(origin)) {
      throw new Error(
        `CORS_ORIGINS entries must be explicit origins such as https://app.example (received "${origin}")`,
      );
    }
  }

  // The sign-in message names the site the user is signing in to (EIP-4361).
  const authUri = (
    optionalString(config.AUTH_URI) ??
    corsOrigins[0] ??
    'http://localhost:5173'
  ).replace(/\/+$/, '');
  let authDomain: string;
  try {
    authDomain = optionalString(config.AUTH_DOMAIN) ?? new URL(authUri).host;
  } catch {
    throw new Error(`AUTH_URI must be an absolute URL (received "${authUri}")`);
  }

  const jwtSecret = optionalString(config.JWT_SECRET);
  if (!jwtSecret || jwtSecret.length < 32) {
    throw new Error(
      'JWT_SECRET must be set to a random string of at least 32 characters',
    );
  }

  const adminWallets = (optionalString(config.ADMIN_WALLET_ADDRESSES) ?? '')
    .split(',')
    .map((address) => address.trim().toLowerCase())
    .filter(Boolean);
  for (const address of adminWallets) {
    if (!/^0x[0-9a-f]{40}$/.test(address)) {
      throw new Error(
        `ADMIN_WALLET_ADDRESSES contains an invalid address: ${address}`,
      );
    }
  }

  return {
    NODE_ENV: nodeEnv,
    PORT: parsePort(config.PORT, 'PORT', 4000),
    API_PREFIX: apiPrefix,
    CORS_ORIGINS: corsOrigins,
    DATABASE_URL: databaseUrl,
    POLYGON_AMOY_RPC_URL: optionalString(config.POLYGON_AMOY_RPC_URL),
    CHAIN_ID: parsePositiveInt(config.CHAIN_ID, 'CHAIN_ID', 80002),
    JWT_SECRET: jwtSecret,
    JWT_EXPIRES_IN_SECONDS: parsePositiveInt(
      config.JWT_EXPIRES_IN_SECONDS,
      'JWT_EXPIRES_IN_SECONDS',
      43200,
    ),
    AUTH_NONCE_TTL_SECONDS: parsePositiveInt(
      config.AUTH_NONCE_TTL_SECONDS,
      'AUTH_NONCE_TTL_SECONDS',
      300,
    ),
    ADMIN_WALLET_ADDRESSES: adminWallets,
    GITHUB_API_URL: (
      optionalString(config.GITHUB_API_URL) ?? 'https://api.github.com'
    ).replace(/\/+$/, ''),
    GITHUB_TOKEN: optionalString(config.GITHUB_TOKEN),
    GITHUB_TIMEOUT_MS: parsePositiveInt(
      config.GITHUB_TIMEOUT_MS,
      'GITHUB_TIMEOUT_MS',
      5000,
    ),
    RISK_EVENT_WINDOW_DAYS: parsePositiveInt(
      config.RISK_EVENT_WINDOW_DAYS,
      'RISK_EVENT_WINDOW_DAYS',
      90,
    ),
    AUTH_DOMAIN: authDomain,
    AUTH_URI: authUri,
    AUTH_RATE_LIMIT_PER_MINUTE: parsePositiveInt(
      config.AUTH_RATE_LIMIT_PER_MINUTE,
      'AUTH_RATE_LIMIT_PER_MINUTE',
      20,
    ),
    TRUST_PROXY: optionalString(config.TRUST_PROXY) === 'true',
  };
}
