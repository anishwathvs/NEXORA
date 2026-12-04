import { Body, Controller, Get, Headers, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { z } from 'zod';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { CurrentUser, Public } from '../../common/auth/decorators.js';
import { ethAddressSchema } from '../../common/validation/schemas.js';
import { UsersService } from '../users/users.service.js';
import { AuthService } from './auth.service.js';

// .strict(): unexpected fields (e.g. an attempt to send `role`) are rejected, not ignored.
const nonceSchema = z.object({ walletAddress: ethAddressSchema }).strict();
const verifySchema = z
  .object({
    walletAddress: ethAddressSchema,
    nonce: z.string().regex(/^[0-9a-f]{32}$/),
    signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/, 'must be a 65-byte hex signature'),
  })
  .strict();

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly users: UsersService,
  ) {}

  /** Step 1: get a one-time message to sign with the wallet. Rate limited per IP. */
  @Public()
  @UseGuards(ThrottlerGuard)
  @Post('nonce')
  @HttpCode(200)
  nonce(@Headers('origin') origin: string | undefined, @Body({ schema: nonceSchema }) body: z.infer<typeof nonceSchema>) {
    this.auth.assertAllowedOrigin(origin);
    return this.auth.createNonce(body.walletAddress);
  }

  /** Step 2: exchange the signature for an access token. Rate limited per IP. */
  @Public()
  @UseGuards(ThrottlerGuard)
  @Post('verify')
  @HttpCode(200)
  verify(@Headers('origin') origin: string | undefined, @Body({ schema: verifySchema }) body: z.infer<typeof verifySchema>) {
    this.auth.assertAllowedOrigin(origin);
    return this.auth.verify(body.walletAddress, body.nonce, body.signature);
  }

  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.users.getProfile(user.id);
  }
}
