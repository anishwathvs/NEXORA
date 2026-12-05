import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import type { EnvironmentVariables } from '../config/env.validation.js';

export interface DatabaseStatus {
  configured: boolean;
  reachable: boolean;
  error?: string;
}

/**
 * Owns the single PrismaClient instance for the API.
 *
 * The client is only created when DATABASE_URL is set, so the server can boot
 * (and report its state through /health) before PostgreSQL is provisioned.
 * Feature services should use `client`, which throws a clear error when the
 * database has not been configured.
 */
@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);
  private readonly prisma: PrismaClient | null;
  private readonly exposeErrors: boolean;

  constructor(config: ConfigService<EnvironmentVariables, true>) {
    this.exposeErrors =
      config.get('NODE_ENV', { infer: true }) !== 'production';
    const connectionString = config.get('DATABASE_URL', { infer: true });
    // Bounded pool: Cloud SQL tiers allow few connections, shared by every
    // instance. Fail fast when the server cannot be reached.
    this.prisma = connectionString
      ? new PrismaClient({
          adapter: new PrismaPg({
            connectionString,
            max: config.get('DATABASE_POOL_MAX', { infer: true }),
            connectionTimeoutMillis: 10_000,
            idleTimeoutMillis: 30_000,
          }),
        })
      : null;
  }

  get isConfigured(): boolean {
    return this.prisma !== null;
  }

  get client(): PrismaClient {
    if (!this.prisma) {
      throw new Error(
        'DATABASE_URL is not set; the database is not configured.',
      );
    }
    return this.prisma;
  }

  async onModuleInit(): Promise<void> {
    if (!this.prisma) {
      this.logger.warn(
        'DATABASE_URL is not set. Starting without a database connection.',
      );
      return;
    }
    // With a driver adapter, $connect() is lazy and does not prove the server
    // is reachable, so verify with a real round-trip instead.
    const status = await this.getStatus();
    if (status.reachable) {
      this.logger.log('Connected to PostgreSQL.');
    } else {
      // Do not crash the API: report the failure and let /health expose it.
      this.logger.error(
        'Could not reach PostgreSQL. Check DATABASE_URL and that the server is running.',
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.prisma?.$disconnect();
  }

  async getStatus(): Promise<DatabaseStatus> {
    if (!this.prisma) return { configured: false, reachable: false };
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return { configured: true, reachable: true };
    } catch (error) {
      const message = describeError(error);
      return {
        configured: true,
        reachable: false,
        // Connection errors can include host names; only surface them outside production.
        error: this.exposeErrors ? message : 'Database unreachable',
      };
    }
  }
}

function describeError(error: unknown): string {
  return error instanceof Error
    ? (error.message.split('\n').filter(Boolean).pop() ?? error.name)
    : String(error);
}
