/**
 * Runtime validation for backend environment variables.
 *
 * Only values required to boot the HTTP server are mandatory. DATABASE_URL is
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
    .map((origin) => origin.trim())
    .filter(Boolean);

  return {
    NODE_ENV: nodeEnv,
    PORT: parsePort(config.PORT, 'PORT', 4000),
    API_PREFIX: apiPrefix,
    CORS_ORIGINS: corsOrigins,
    DATABASE_URL: databaseUrl,
    POLYGON_AMOY_RPC_URL: optionalString(config.POLYGON_AMOY_RPC_URL),
    CHAIN_ID: parsePositiveInt(config.CHAIN_ID, 'CHAIN_ID', 80002),
  };
}
