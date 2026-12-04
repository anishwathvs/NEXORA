import { Body, Controller, Delete, Get, Post, Query } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { CurrentUser } from '../../common/auth/decorators.js';
import { IdParam } from '../../common/validation/schemas.js';
import {
  createDependencySchema,
  graphQuerySchema,
  listDependenciesSchema,
  type CreateDependencyDto,
  type GraphQueryDto,
  type ListDependenciesDto,
} from './dependencies.dto.js';
import { DependenciesService } from './dependencies.service.js';

@Controller('dependencies')
export class DependenciesController {
  constructor(private readonly dependencies: DependenciesService) {}

  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @Body({ schema: createDependencySchema }) body: CreateDependencyDto,
  ) {
    return this.dependencies.create(body, user);
  }

  @Get()
  list(@Query({ schema: listDependenciesSchema }) query: ListDependenciesDto) {
    return this.dependencies.list(query);
  }

  /** Nodes and edges for the dependency-graph view. */
  @Get('graph')
  graph(@Query({ schema: graphQuerySchema }) query: GraphQueryDto) {
    return this.dependencies.graphData(query);
  }

  @Get(':id')
  get(@IdParam() id: string) {
    return this.dependencies.get(id);
  }

  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @IdParam() id: string) {
    return this.dependencies.remove(id, user);
  }
}
