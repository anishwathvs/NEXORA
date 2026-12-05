import { Module, StandardSchemaValidationPipe } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuditModule } from './common/audit/audit.module.js';
import { JsonSafeInterceptor } from './common/http/json-safe.interceptor.js';
import { AppExceptionFilter } from './common/http/prisma-exception.filter.js';
import { rateLimitOptions } from './common/http/rate-limit.js';
import { validateEnv, type EnvironmentVariables } from './config/env.validation.js';
import { HealthModule } from './health/health.module.js';
import { FEATURE_MODULES } from './modules/index.js';
import { PrismaModule } from './prisma/prisma.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      envFilePath: ['.env.local', '.env'],
      // Tests configure the environment explicitly and must not read local .env files.
      ignoreEnvFile: process.env.NODE_ENV === 'test',
      validate: validateEnv,
    }),
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvironmentVariables, true>) =>
        rateLimitOptions({
          API_RATE_LIMIT_PER_MINUTE: config.get('API_RATE_LIMIT_PER_MINUTE', { infer: true }),
          AUTH_RATE_LIMIT_PER_MINUTE: config.get('AUTH_RATE_LIMIT_PER_MINUTE', { infer: true }),
        }),
    }),
    PrismaModule,
    AuditModule,
    HealthModule,
    ...FEATURE_MODULES,
  ],
  providers: [
    // Validates every @Body/@Query/@Param that declares a Zod schema.
    { provide: APP_PIPE, useValue: new StandardSchemaValidationPipe() },
    { provide: APP_FILTER, useClass: AppExceptionFilter },
    { provide: APP_INTERCEPTOR, useClass: JsonSafeInterceptor },
  ],
})
export class AppModule {}
