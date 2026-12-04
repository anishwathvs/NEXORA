import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from './audit.service.js';

const auditQuerySchema = z.object({
  entityType: z.enum([
    'User',
    'Project',
    'Maintainer',
    'Dependency',
    'Commitment',
    'EscrowRecord',
    'Event',
    'MigrationPR',
    'Approval',
    'Execution',
  ]),
  entityId: z.uuid(),
});

@Controller('audit')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  /** Audit trail of one entity, oldest first. */
  @Get()
  list(
    @Query({ schema: auditQuerySchema })
    query: z.infer<typeof auditQuerySchema>,
  ) {
    return this.audit.list(query.entityType, query.entityId);
  }
}
