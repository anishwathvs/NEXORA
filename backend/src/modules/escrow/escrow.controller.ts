import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { CurrentUser } from '../../common/auth/decorators.js';
import {
  amountSchema,
  ethAddressSchema,
  IdParam,
  paginationSchema,
  txHashSchema,
} from '../../common/validation/schemas.js';
import { EscrowService } from './escrow.service.js';

const depositSchema = z
  .object({
    commitmentId: z.uuid(),
    amount: amountSchema,
    txHash: txHashSchema,
    fromAddress: ethAddressSchema,
    tokenAddress: ethAddressSchema.optional(),
  })
  .strict();

const listSchema = paginationSchema.extend({
  commitmentId: z.uuid().optional(),
  status: z.enum(['PENDING_CONFIRMATION', 'CONFIRMED', 'FAILED']).optional(),
});

@Controller()
export class EscrowController {
  constructor(private readonly escrow: EscrowService) {}

  /** Record an escrow deposit transaction (sponsor maintainers). Counts once confirmed on-chain. */
  @Post('escrow/deposits')
  recordDeposit(
    @CurrentUser() user: AuthUser,
    @Body({ schema: depositSchema }) body: z.infer<typeof depositSchema>,
  ) {
    return this.escrow.recordDeposit(body, user);
  }

  @Get('escrow')
  list(@Query({ schema: listSchema }) query: z.infer<typeof listSchema>) {
    return this.escrow.list(query);
  }

  @Get('escrow/:id')
  get(@IdParam() id: string) {
    return this.escrow.get(id);
  }

  @Get('commitments/:id/funding')
  funding(@IdParam() id: string) {
    return this.escrow.fundingSummary(id);
  }
}
