import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../common/auth/decorators.js';
import {
  PrismaService,
  type DatabaseStatus,
} from '../prisma/prisma.service.js';

export interface HealthResponse {
  status: 'ok' | 'degraded';
  service: 'nexora-backend';
  uptimeSeconds: number;
  timestamp: string;
  database: DatabaseStatus;
}

// Cloud Run's probes must never be refused by the per-IP rate limit.
@SkipThrottle({ api: true, auth: true })
@Public()
@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  /** Overall state, always 200 so monitoring can read why it is degraded. */
  @Get()
  async check(): Promise<HealthResponse> {
    const database = await this.prisma.getStatus();
    return {
      status: database.reachable ? 'ok' : 'degraded',
      service: 'nexora-backend',
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
      database,
    };
  }

  /** Liveness: the process answers. Never touches the database. */
  @Get('live')
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  /**
   * Readiness: 503 until PostgreSQL is configured and answers, so Cloud Run's
   * startup probe keeps traffic on the previous revision when the database
   * is unreachable.
   */
  @Get('ready')
  async ready(): Promise<{ status: 'ready' }> {
    const database = await this.prisma.getStatus();
    if (!database.reachable)
      throw new ServiceUnavailableException(
        database.configured
          ? 'Database unreachable'
          : 'Database not configured',
      );
    return { status: 'ready' };
  }
}
