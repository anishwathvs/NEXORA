import { SetMetadata, type ExecutionContext } from '@nestjs/common';
import type { ThrottlerModuleOptions } from '@nestjs/throttler';
import type { EnvironmentVariables } from '../../config/env.validation.js';

const AUTH_RATE_LIMIT = 'nexora:auth-rate-limit';

/** Applies the stricter sign-in limit (AUTH_RATE_LIMIT_PER_MINUTE) to a route. */
export const AuthRateLimit = () => SetMetadata(AUTH_RATE_LIMIT, true);

function hasAuthRateLimit(context: ExecutionContext): boolean {
  return Reflect.getMetadata(AUTH_RATE_LIMIT, context.getHandler()) === true;
}

/**
 * Two per-IP limits, enforced by the global ThrottlerGuard:
 * - "api": every route, API_RATE_LIMIT_PER_MINUTE (health checks opt out);
 * - "auth": only routes marked @AuthRateLimit(), AUTH_RATE_LIMIT_PER_MINUTE,
 *   counted per route.
 * Counters live in memory, so each Cloud Run instance counts on its own.
 */
export function rateLimitOptions(
  env: Pick<EnvironmentVariables, 'API_RATE_LIMIT_PER_MINUTE' | 'AUTH_RATE_LIMIT_PER_MINUTE'>,
): ThrottlerModuleOptions {
  return [
    {
      name: 'api',
      ttl: 60_000,
      limit: env.API_RATE_LIMIT_PER_MINUTE,
      // One counter per client across all routes (the default key is per route).
      generateKey: (_context, tracker, name) => `${name}:${tracker}`,
    },
    {
      name: 'auth',
      ttl: 60_000,
      limit: env.AUTH_RATE_LIMIT_PER_MINUTE,
      skipIf: (context) => !hasAuthRateLimit(context),
    },
  ];
}
