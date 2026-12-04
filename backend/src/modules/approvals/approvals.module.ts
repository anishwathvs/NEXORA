import { Module } from '@nestjs/common';
import { CommitmentsModule } from '../commitments/commitments.module.js';
import { ExecutionsModule } from '../executions/executions.module.js';
import { MigrationsModule } from '../migrations/migrations.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { ApprovalsController } from './approvals.controller.js';
import { ApprovalsService } from './approvals.service.js';

/** ApprovalsModule — authorised maintainer review of migration PRs. */
@Module({
  imports: [
    MigrationsModule,
    CommitmentsModule,
    ExecutionsModule,
    ProjectsModule,
  ],
  controllers: [ApprovalsController],
  providers: [ApprovalsService],
})
export class ApprovalsModule {}
