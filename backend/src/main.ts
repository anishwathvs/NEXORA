import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { applyHttpSecurity } from './common/http/security.js';
import { serveStaticSite } from './common/http/static-site.js';
import { createLogger } from './common/logging/cloud-logger.js';
import type { EnvironmentVariables } from './config/env.validation.js';

async function bootstrap(): Promise<void> {
  // rawBody: the GitHub webhook signature is checked over the exact bytes received.
  // LOG_FORMAT=json (set in the container image): structured logs for Cloud Logging.
  const logger = createLogger(process.env['LOG_FORMAT']);
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
    ...(logger ? { logger } : {}),
  });
  const config = app.get(ConfigService<EnvironmentVariables, true>);

  const prefix = config.get('API_PREFIX', { infer: true });
  const port = config.get('PORT', { infer: true });

  app.setGlobalPrefix(prefix);
  applyHttpSecurity(app, {
    CORS_ORIGINS: config.get('CORS_ORIGINS', { infer: true }),
    TRUST_PROXY: config.get('TRUST_PROXY', { infer: true }),
  });
  // Single-container deployments serve the built frontend from here.
  const staticDir = process.env['STATIC_DIR']?.trim() || undefined;
  if (serveStaticSite(app, staticDir, prefix)) {
    Logger.log(`Serving the frontend from ${staticDir}`, 'Bootstrap');
  }
  app.enableShutdownHooks();

  await app.listen(port);
  Logger.log(`NEXORA API listening on http://localhost:${port}/${prefix}`, 'Bootstrap');
}

await bootstrap();
