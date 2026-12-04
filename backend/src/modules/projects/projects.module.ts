import { Module } from '@nestjs/common';
import { GithubIntegrationModule } from '../github-integration/github-integration.module.js';
import { ProjectAccessService } from './project-access.service.js';
import { ProjectsController } from './projects.controller.js';
import { ProjectsService } from './projects.service.js';
import { RepositoryVerificationService } from './repository-verification.service.js';

/** ProjectsModule — project registry (GitHub repositories, checked on GitHub), maintainers and project-scoped access control. */
@Module({
  imports: [GithubIntegrationModule],
  controllers: [ProjectsController],
  providers: [
    ProjectsService,
    ProjectAccessService,
    RepositoryVerificationService,
  ],
  exports: [ProjectAccessService, RepositoryVerificationService],
})
export class ProjectsModule {}
