import { Module } from '@nestjs/common';
import { CommitmentsModule } from '../commitments/commitments.module.js';
import { GithubIntegrationModule } from '../github-integration/github-integration.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { MigrationsController } from './migrations.controller.js';
import { MigrationsService } from './migrations.service.js';

/** MigrationsModule — migration PR submissions and their GitHub evidence. */
@Module({
  imports: [CommitmentsModule, ProjectsModule, GithubIntegrationModule],
  controllers: [MigrationsController],
  providers: [MigrationsService],
  exports: [MigrationsService],
})
export class MigrationsModule {}
