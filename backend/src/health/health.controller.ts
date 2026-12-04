import { Controller, Get } from '@nestjs/common';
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

@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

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
}
