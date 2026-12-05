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
  /**
   * Most PostgreSQL connections one instance may open (pg pool size). Keep
   * instances × this below the server's max_connections.
   */
  DATABASE_POOL_MAX: number;
  POLYGON_AMOY_RPC_URL?: string;
  CHAIN_ID: number;
  JWT_SECRET: string;
  JWT_EXPIRES_IN_SECONDS: number;
  AUTH_NONCE_TTL_SECONDS: number;
  ADMIN_WALLET_ADDRESSES: string[];
  GITHUB_API_URL: string;
  GITHUB_TOKEN?: string;
  GITHUB_TIMEOUT_MS: number;
  /**
   * true: refuse to register a project whose repository GitHub does not
   * confirm exists (404). Default false: such projects are registered with
   * repository status NOT_FOUND, shown in the UI.
   */
  GITHUB_REQUIRE_REPOSITORY: boolean;
  /**
   * Master secret for GitHub webhooks. Each project's webhook secret is
   * derived from it, so one project's maintainers cannot sign another's
   * deliveries. Unset: the webhook endpoint answers 503.
   */
  GITHUB_WEBHOOK_SECRET?: string;
  RISK_EVENT_WINDOW_DAYS: number;
  AUTH_DOMAIN: string;
  AUTH_URI: string;
  AUTH_RATE_LIMIT_PER_MINUTE: number;
  /** Requests per minute per client IP across the whole API (per instance). */
  API_RATE_LIMIT_PER_MINUTE: number;
  TRUST_PROXY: boolean;
  /** Validated blockchain settings; `enabled: false` when not configured. */
  CHAIN: ChainSettings;
}

/**
 * Blockchain integration settings (docs/blockchain-integration.md).
 * Private keys are kept here only to build signers; they are never logged,
 * returned by any endpoint or written to the database.
 */
export interface ChainSettings {
  enabled: boolean;
  chainId: number;
  rpcUrl?: string;
  registryAddress?: string;
  escrowAddress?: string;
  /** Test token offered by the faucet (MockERC20). */
  testTokenAddress?: string;
  startBlock: number;
  /** "finalized" block tag, or a fixed number of confirmations. */
  finality: 'finalized' | number;
  /** 0 disables the background timers (listener and relayer run on demand). */
  pollIntervalMs: number;
  logBlockRange: number;
  /**
   * Lets the event oracle send `trigger` for a SIMULATED event (the event stays
   * UNVERIFIED and is labelled simulated). Off by default; refused in production
   * and on any chain outside TEST_CHAIN_IDS. Release still needs the registered
   * approvers' EIP-712 signatures and a funded escrow.
   */
  allowSimulatedTrigger: boolean;
  /** TRIGGER_ROLE key: may only start settlement windows. */
  oraclePrivateKey?: string;
  /** Holds no authority: submits releases and chain-reaction triggers. */
  relayerPrivateKey?: string;
  /** MockERC20 owner key; only honoured on test chains. */
  faucetPrivateKey?: string;
  faucetAmount: string;
  faucetCooldownSeconds: number;
  explorerUrl?: string;
  /** RPC URL wallets may be pointed at (shown to browsers; never CHAIN_RPC_URL). */
  publicRpcUrl?: string;
}

/** Chains where the MockERC20 faucet may run (Hardhat, Ganache, Polygon Amoy). */
export const TEST_CHAIN_IDS: readonly number[] = [31337, 1337, 80002];

function parseNonNegativeInt(
  raw: unknown,
  name: string,
  fallback: number,
): number {
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(
      `${name} must be a non-negative integer (received ${JSON.stringify(raw)})`,
    );
  }
  return value;
}

function optionalAddress(raw: unknown, name: string): string | undefined {
  const value = optionalString(raw);
  if (value === undefined) return undefined;
  if (!/^0x[0-9a-fA-F]{40}$/.test(value) || /^0x0{40}$/.test(value)) {
    throw new Error(`${name} must be a non-zero 0x-prefixed address`);
  }
  return value.toLowerCase();
}

function optionalPrivateKey(raw: unknown, name: string): string | undefined {
  const value = optionalString(raw);
  if (value === undefined) return undefined;
  // Never echo the value in the error.
  if (!/^0x[0-9a-fA-F]{64}$/.test(value) || /^0x0{64}$/.test(value)) {
    throw new Error(`${name} must be a 0x-prefixed 32-byte hex private key`);
  }
  return value;
}

function parseChainSettings(
  config: Record<string, unknown>,
  chainId: number,
  nodeEnv: NodeEnv,
): ChainSettings {
  const enabled = optionalString(config.BLOCKCHAIN_ENABLED) === 'true';
  const rpcUrl =
    optionalString(config.CHAIN_RPC_URL) ??
    optionalString(config.POLYGON_AMOY_RPC_URL);
  if (rpcUrl && !/^(https?|wss?):\/\//.test(rpcUrl)) {
    throw new Error('CHAIN_RPC_URL must be an http(s) or ws(s) URL');
  }
  const finalityRaw = optionalString(config.CHAIN_FINALITY) ?? 'finalized';
  let finality: ChainSettings['finality'];
  if (finalityRaw === 'finalized') finality = 'finalized';
  else {
    const confirmations = Number(finalityRaw);
    if (!Number.isInteger(confirmations) || confirmations < 1) {
      throw new Error(
        'CHAIN_FINALITY must be "finalized" or a positive number of confirmations',
      );
    }
    finality = confirmations;
  }
  const faucetAmount = optionalString(config.FAUCET_AMOUNT) ?? '1000';
  if (
    !/^\d{1,12}(\.\d{1,18})?$/.test(faucetAmount) ||
    Number(faucetAmount) <= 0
  ) {
    throw new Error('FAUCET_AMOUNT must be a positive decimal amount');
  }

  const allowSimulatedRaw =
    optionalString(config.ALLOW_SIMULATED_ONCHAIN_TRIGGER) ?? 'false';
  if (allowSimulatedRaw !== 'true' && allowSimulatedRaw !== 'false') {
    throw new Error(
      'ALLOW_SIMULATED_ONCHAIN_TRIGGER must be "true" or "false"',
    );
  }
  const allowSimulatedTrigger = allowSimulatedRaw === 'true';
  if (allowSimulatedTrigger && nodeEnv === 'production') {
    throw new Error(
      'ALLOW_SIMULATED_ONCHAIN_TRIGGER is not allowed in production',
    );
  }
  if (allowSimulatedTrigger && !TEST_CHAIN_IDS.includes(chainId)) {
    throw new Error(
      `ALLOW_SIMULATED_ONCHAIN_TRIGGER is only allowed on test chains (${TEST_CHAIN_IDS.join(', ')})`,
    );
  }

  const settings: ChainSettings = {
    enabled,
    chainId,
    allowSimulatedTrigger,
    rpcUrl,
    registryAddress: optionalAddress(
      config.COMMITMENT_REGISTRY_ADDRESS,
      'COMMITMENT_REGISTRY_ADDRESS',
    ),
    escrowAddress: optionalAddress(
      config.ESCROW_MANAGER_ADDRESS,
      'ESCROW_MANAGER_ADDRESS',
    ),
    testTokenAddress: optionalAddress(
      config.TEST_TOKEN_ADDRESS,
      'TEST_TOKEN_ADDRESS',
    ),
    startBlock: parseNonNegativeInt(
      config.CHAIN_START_BLOCK,
      'CHAIN_START_BLOCK',
      0,
    ),
    finality,
    pollIntervalMs: parseNonNegativeInt(
      config.CHAIN_POLL_INTERVAL_MS,
      'CHAIN_POLL_INTERVAL_MS',
      15000,
    ),
    logBlockRange: parsePositiveInt(
      config.CHAIN_LOG_BLOCK_RANGE,
      'CHAIN_LOG_BLOCK_RANGE',
      2000,
    ),
    oraclePrivateKey: optionalPrivateKey(
      config.ORACLE_PRIVATE_KEY,
      'ORACLE_PRIVATE_KEY',
    ),
    relayerPrivateKey: optionalPrivateKey(
      config.RELAYER_PRIVATE_KEY,
      'RELAYER_PRIVATE_KEY',
    ),
    faucetPrivateKey: optionalPrivateKey(
      config.FAUCET_PRIVATE_KEY,
      'FAUCET_PRIVATE_KEY',
    ),
    faucetAmount,
    faucetCooldownSeconds: parseNonNegativeInt(
      config.FAUCET_COOLDOWN_SECONDS,
      'FAUCET_COOLDOWN_SECONDS',
      3600,
    ),
    explorerUrl: (
      optionalString(config.CHAIN_EXPLORER_URL) ??
      (chainId === 80002 ? 'https://amoy.polygonscan.com' : undefined)
    )?.replace(/\/+$/, ''),
    publicRpcUrl:
      optionalString(config.CHAIN_PUBLIC_RPC_URL) ??
      (chainId === 80002 ? 'https://rpc-amoy.polygon.technology' : undefined),
  };
  if (settings.publicRpcUrl && !/^https?:\/\//.test(settings.publicRpcUrl)) {
    throw new Error('CHAIN_PUBLIC_RPC_URL must be an http(s) URL');
  }

  if (enabled) {
    const missing = [
      ['CHAIN_RPC_URL', settings.rpcUrl],
      ['COMMITMENT_REGISTRY_ADDRESS', settings.registryAddress],
      ['ESCROW_MANAGER_ADDRESS', settings.escrowAddress],
    ]
      .filter(([, value]) => !value)
      .map(([name]) => name);
    if (missing.length > 0) {
      throw new Error(`BLOCKCHAIN_ENABLED=true requires ${missing.join(', ')}`);
    }
    if (settings.registryAddress === settings.escrowAddress) {
      throw new Error(
        'COMMITMENT_REGISTRY_ADDRESS and ESCROW_MANAGER_ADDRESS must differ',
      );
    }
    if (
      settings.oraclePrivateKey &&
      settings.oraclePrivateKey === settings.relayerPrivateKey &&
      nodeEnv === 'production'
    ) {
      throw new Error(
        'ORACLE_PRIVATE_KEY and RELAYER_PRIVATE_KEY must be different keys in production',
      );
    }
  }
  if (settings.faucetPrivateKey && !TEST_CHAIN_IDS.includes(chainId)) {
    throw new Error(
      `FAUCET_PRIVATE_KEY is only allowed on test chains (${TEST_CHAIN_IDS.join(', ')})`,
    );
  }
  return settings;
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

function parseBoundedInt(
  raw: unknown,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const value = parsePositiveInt(raw, name, fallback);
  if (value < min || value > max) {
    throw new Error(
      `${name} must be between ${min} and ${max} (received ${value})`,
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

  const webhookSecret = optionalString(config.GITHUB_WEBHOOK_SECRET);
  if (webhookSecret !== undefined && webhookSecret.length < 32)
    throw new Error(
      'GITHUB_WEBHOOK_SECRET must be a random string of at least 32 characters',
    );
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

  const chainId = parsePositiveInt(config.CHAIN_ID, 'CHAIN_ID', 80002);

  return {
    NODE_ENV: nodeEnv,
    PORT: parsePort(config.PORT, 'PORT', 4000),
    API_PREFIX: apiPrefix,
    CORS_ORIGINS: corsOrigins,
    DATABASE_URL: databaseUrl,
    DATABASE_POOL_MAX: parseBoundedInt(
      config.DATABASE_POOL_MAX,
      'DATABASE_POOL_MAX',
      10,
      1,
      100,
    ),
    POLYGON_AMOY_RPC_URL: optionalString(config.POLYGON_AMOY_RPC_URL),
    CHAIN_ID: chainId,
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
    GITHUB_WEBHOOK_SECRET: webhookSecret,
    GITHUB_REQUIRE_REPOSITORY:
      optionalString(config.GITHUB_REQUIRE_REPOSITORY) === 'true',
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
    API_RATE_LIMIT_PER_MINUTE: parsePositiveInt(
      config.API_RATE_LIMIT_PER_MINUTE,
      'API_RATE_LIMIT_PER_MINUTE',
      600,
    ),
    TRUST_PROXY: optionalString(config.TRUST_PROXY) === 'true',
    CHAIN: parseChainSettings(config, chainId, nodeEnv),
  };
}
