import type { INestApplication } from '@nestjs/common';
import type { EnvironmentVariables } from '../../config/env.validation.js';

interface ExpressLike {
  disable(setting: string): void;
  set(setting: string, value: unknown): void;
  use(handler: (req: unknown, res: { setHeader(name: string, value: string): void }, next: () => void) => void): void;
}

/**
 * HTTP hardening shared by the server and the e2e tests: strict CORS (explicit
 * origins, methods and headers; no cookies), baseline security headers and an
 * opt-in trust-proxy setting so rate limits see the real client IP.
 */
export function applyHttpSecurity(app: INestApplication, env: Pick<EnvironmentVariables, 'CORS_ORIGINS' | 'TRUST_PROXY'>): void {
  const http = app.getHttpAdapter().getInstance() as ExpressLike;
  http.disable('x-powered-by');
  if (env.TRUST_PROXY) http.set('trust proxy', 1);
  http.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.enableCors({
    origin: env.CORS_ORIGINS,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    credentials: false,
    maxAge: 600,
  });
}
