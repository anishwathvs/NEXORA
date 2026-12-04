import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module.js';
import { DependenciesController } from './dependencies.controller.js';
import { DependenciesService } from './dependencies.service.js';
import { GraphService } from './graph.service.js';
import { RiskController } from './risk.controller.js';
import { RiskService } from './risk.service.js';

/**
 * DependenciesModule — upstream/downstream relationships, graph traversal,
 * graph data for visualisation and the Dependency Risk Radar.
 */
@Module({
  imports: [ProjectsModule],
  controllers: [DependenciesController, RiskController],
  providers: [DependenciesService, GraphService, RiskService],
  exports: [GraphService],
})
export class DependenciesModule {}
