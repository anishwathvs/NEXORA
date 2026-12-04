import {
  Body,
  Controller,
  Get,
  HttpCode,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { CurrentUser, Roles } from '../../common/auth/decorators.js';
import { AuditService } from '../../common/audit/audit.service.js';
import { IdParam } from '../../common/validation/schemas.js';
import {
  createCommitmentSchema,
  listCommitmentsSchema,
  updateCommitmentSchema,
  type CreateCommitmentDto,
  type ListCommitmentsDto,
  type UpdateCommitmentDto,
} from './commitments.dto.js';
import { CommitmentsService } from './commitments.service.js';

@Controller('commitments')
export class CommitmentsController {
  constructor(
    private readonly commitments: CommitmentsService,
    private readonly audit: AuditService,
  ) {}

  /** Dry-run validation of a WHEN / IF / THEN commitment; writes nothing. */
  @Post('validate')
  @HttpCode(200)
  validate(
    @CurrentUser() user: AuthUser,
    @Body({ schema: createCommitmentSchema }) body: CreateCommitmentDto,
  ) {
    return this.commitments.validate(body, user);
  }

  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @Body({ schema: createCommitmentSchema }) body: CreateCommitmentDto,
  ) {
    return this.commitments.create(body, user);
  }

  @Get()
  list(
    @Query({ schema: listCommitmentsSchema }) query: ListCommitmentsDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.commitments.list(query, user);
  }

  /** Admin maintenance: expire triggered commitments past their deadline. */
  @Post('expire-overdue')
  @HttpCode(200)
  @Roles('ADMIN')
  expireOverdue(@CurrentUser() user: AuthUser) {
    return this.commitments.expireOverdue(user);
  }

  @Get(':id')
  get(@IdParam() id: string) {
    return this.commitments.get(id);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @IdParam() id: string,
    @Body({ schema: updateCommitmentSchema }) body: UpdateCommitmentDto,
  ) {
    return this.commitments.update(id, body, user);
  }

  @Post(':id/activate')
  @HttpCode(200)
  activate(@CurrentUser() user: AuthUser, @IdParam() id: string) {
    return this.commitments.activate(id, user);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@CurrentUser() user: AuthUser, @IdParam() id: string) {
    return this.commitments.cancel(id, user);
  }

  @Get(':id/audit')
  async auditTrail(@IdParam() id: string) {
    await this.commitments.getRaw(id);
    return this.audit.list('Commitment', id);
  }
}
