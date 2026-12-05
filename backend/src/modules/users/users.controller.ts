import { Body, Controller, Get, Patch } from '@nestjs/common';
import { z } from 'zod';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { CurrentUser, Roles } from '../../common/auth/decorators.js';
import { IdParam } from '../../common/validation/schemas.js';
import { UsersService } from './users.service.js';

const updateProfileSchema = z
  .object({
    displayName: z.string().trim().min(1).max(80).nullable().optional(),
    githubUsername: z
      .string()
      .trim()
      .regex(
        /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/,
        'must be a valid GitHub username',
      )
      .nullable()
      .optional(),
    email: z.email().max(254).nullable().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'provide at least one field');

const setRoleSchema = z.object({ role: z.enum(['USER', 'ADMIN']) }).strict();

@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.users.getProfile(user.id);
  }

  @Patch('me')
  updateMe(
    @CurrentUser() user: AuthUser,
    @Body({ schema: updateProfileSchema })
    body: z.infer<typeof updateProfileSchema>,
  ) {
    return this.users.updateProfile(user.id, body);
  }

  @Get(':id')
  get(@IdParam() id: string) {
    return this.users.getPublic(id);
  }

  @Patch(':id/role')
  @Roles('ADMIN')
  setRole(
    @CurrentUser() actor: AuthUser,
    @IdParam() id: string,
    @Body({ schema: setRoleSchema }) body: z.infer<typeof setRoleSchema>,
  ) {
    return this.users.setRole(actor.id, id, body.role);
  }
}
