import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';

export type Db = Prisma.TransactionClient;

export interface AuditEntry {
  actorId: string | null;
  action: string;
  entityType:
    | 'User'
    | 'Project'
    | 'Maintainer'
    | 'Dependency'
    | 'Commitment'
    | 'EscrowRecord'
    | 'Event'
    | 'MigrationPR'
    | 'Approval'
    | 'Execution'
    | 'ProcessedLog'
    | 'ChainTransaction'
    | 'ReleaseSignature'
    | 'ContractDeployment'
    | 'WebhookDelivery';
  entityId: string;
  metadata?: Prisma.InputJsonValue;
}

/** Append-only audit trail. Always write inside the transaction of the change. */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async record(db: Db, entry: AuditEntry): Promise<void> {
    await db.auditLog.create({ data: entry });
  }

  async list(entityType: string, entityId: string) {
    return this.prisma.client.auditLog.findMany({
      where: { entityType, entityId },
      orderBy: { createdAt: 'asc' },
      include: {
        actor: { select: { id: true, walletAddress: true, displayName: true } },
      },
    });
  }
}
