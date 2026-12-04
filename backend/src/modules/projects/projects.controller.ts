import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { CurrentUser } from '../../common/auth/decorators.js';
import { IdParam } from '../../common/validation/schemas.js';
import {
  addMaintainerSchema,
  listProjectsSchema,
  registerProjectSchema,
  updateProjectSchema,
  type AddMaintainerDto,
  type ListProjectsDto,
  type RegisterProjectDto,
  type UpdateProjectDto,
} from './projects.dto.js';
import { ProjectsService } from './projects.service.js';
import { RepositoryVerificationService } from './repository-verification.service.js';

@Controller('projects')
export class ProjectsController {
  constructor(
    private readonly projects: ProjectsService,
    private readonly repositories: RepositoryVerificationService,
  ) {}

  /** Register a project from its GitHub repository URL; the caller becomes OWNER. */
  @Post()
  register(
    @CurrentUser() user: AuthUser,
    @Body({ schema: registerProjectSchema }) body: RegisterProjectDto,
  ) {
    return this.projects.register(body, user);
  }

  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Query({ schema: listProjectsSchema }) query: ListProjectsDto,
  ) {
    return this.projects.list(query, user);
  }

  @Get(':id')
  get(@IdParam() id: string) {
    return this.projects.get(id);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @IdParam() id: string,
    @Body({ schema: updateProjectSchema }) body: UpdateProjectDto,
  ) {
    return this.projects.update(id, body, user);
  }

  /** Archive (soft-delete). Owner only; blocked while commitments are in progress. */
  @Delete(':id')
  archive(@CurrentUser() user: AuthUser, @IdParam() id: string) {
    return this.projects.archive(id, user);
  }

  /** Repository and ownership status, with the ownership-file instructions (maintainers). */
  @Get(':id/repository')
  repository(@CurrentUser() user: AuthUser, @IdParam() id: string) {
    return this.repositories.status(id, user);
  }

  /** Look the repository up on GitHub again (maintainers). */
  @Post(':id/repository/check')
  @HttpCode(200)
  checkRepository(@CurrentUser() user: AuthUser, @IdParam() id: string) {
    return this.repositories.recheck(id, user);
  }

  /** Verify control of the repository from its committed .nexora-verify file (maintainers). */
  @Post(':id/ownership/verify')
  @HttpCode(200)
  verifyOwnership(@CurrentUser() user: AuthUser, @IdParam() id: string) {
    return this.repositories.verifyByFile(id, user);
  }

  @Get(':id/maintainers')
  maintainers(@IdParam() id: string) {
    return this.projects.listMaintainers(id);
  }

  @Post(':id/maintainers')
  addMaintainer(
    @CurrentUser() user: AuthUser,
    @IdParam() id: string,
    @Body({ schema: addMaintainerSchema }) body: AddMaintainerDto,
  ) {
    return this.projects.addMaintainer(id, body, user);
  }

  @Delete(':id/maintainers/:userId')
  removeMaintainer(
    @CurrentUser() user: AuthUser,
    @IdParam() id: string,
    @IdParam('userId') userId: string,
  ) {
    return this.projects.removeMaintainer(id, userId, user);
  }
}
