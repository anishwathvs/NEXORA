import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, type FundingStatus } from '../../generated/prisma/client.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { AuditService, type Db } from '../../common/audit/audit.service.js';
import { isUniqueViolation } from '../../common/http/prisma-exception.filter.js';
import type { Page } from '../../common/validation/schemas.js';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { TERMINAL_STATUSES } from '../commitments/commitment-rules.js';
import { CommitmentsService } from '../commitments/commitments.service.js';

export interface RecordDepositDto {
  commitmentId: string;
  amount: string;
  txHash: string;
  fromAddress: string;
  tokenAddress?: string;
}

/**
 * Off-chain ledger of escrow movements for commitments.
 *
 * Deposits recorded through the API start as PENDING_CONFIRMATION and do not
 * count towards funding. Only confirmed records (set by the blockchain
 * integration via `confirmRecord`, which is not exposed over HTTP) change a
 * commitment's funded amount and funding status.
 */
@Injectable()
export class EscrowService {
  private readonly chainId: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly commitments: CommitmentsService,
    private readonly audit: AuditService,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.chainId = config.get('CHAIN_ID', { infer: true });
  }

  async recordDeposit(dto: RecordDepositDto, user: AuthUser) {
    const commitment = await this.commitments.getRaw(dto.commitmentId);
    await this.commitments.assertSponsorAccess(commitment, user);
    if (TERMINAL_STATUSES.includes(commitment.status)) {
      throw new ConflictException(
        `Cannot fund a ${commitment.status} commitment`,
      );
    }
    if (
      commitment.tokenAddress &&
      dto.tokenAddress &&
      commitment.tokenAddress !== dto.tokenAddress
    ) {
      throw new ConflictException(
        'tokenAddress does not match the commitment token',
      );
    }
    try {
      return await this.prisma.client.$transaction(async (tx) => {
        const record = await tx.escrowRecord.create({
          data: {
            commitmentId: commitment.id,
            type: 'DEPOSIT',
            status: 'PENDING_CONFIRMATION',
            amount: dto.amount,
            tokenSymbol: commitment.tokenSymbol,
            tokenAddress: dto.tokenAddress ?? commitment.tokenAddress,
            fromAddress: dto.fromAddress,
            chainId: this.chainId,
            txHash: dto.txHash,
            recordedById: user.id,
          },
        });
        await this.audit.record(tx, {
          actorId: user.id,
          action: 'escrow.deposit_recorded',
          entityType: 'EscrowRecord',
          entityId: record.id,
          metadata: {
            commitmentId: commitment.id,
            amount: dto.amount,
            txHash: dto.txHash,
          },
        });
        return record;
      });
    } catch (error) {
      if (isUniqueViolation(error))
        throw new ConflictException(
          'This transaction hash is already recorded',
        );
      throw error;
    }
  }

  async list(query: {
    commitmentId?: string;
    status?: 'PENDING_CONFIRMATION' | 'CONFIRMED' | 'FAILED';
    skip: number;
    take: number;
  }): Promise<Page<unknown>> {
    const where: Prisma.EscrowRecordWhereInput = {
      ...(query.commitmentId ? { commitmentId: query.commitmentId } : {}),
      ...(query.status ? { status: query.status } : {}),
    };
    const db = this.prisma.client;
    const [items, total] = await db.$transaction([
      db.escrowRecord.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: query.skip,
        take: query.take,
      }),
      db.escrowRecord.count({ where }),
    ]);
    return { items, total, skip: query.skip, take: query.take };
  }

  async get(id: string) {
    const record = await this.prisma.client.escrowRecord.findUnique({
      where: { id },
    });
    if (!record) throw new NotFoundException(`Escrow record ${id} not found`);
    return record;
  }

  async fundingSummary(commitmentId: string) {
    const commitment = await this.commitments.getRaw(commitmentId);
    const pending = await this.prisma.client.escrowRecord.aggregate({
      where: { commitmentId, type: 'DEPOSIT', status: 'PENDING_CONFIRMATION' },
      _sum: { amount: true },
    });
    const gap = Prisma.Decimal.max(
      commitment.amount.minus(commitment.fundedAmount),
      0,
    );
    return {
      commitmentId,
      tokenSymbol: commitment.tokenSymbol,
      amount: commitment.amount,
      confirmedAmount: commitment.fundedAmount,
      pendingAmount: pending._sum.amount ?? new Prisma.Decimal(0),
      fundingGap: gap,
      fundingStatus: commitment.fundingStatus,
    };
  }

  /**
   * Marks a record as confirmed on-chain and recomputes the commitment's
   * funding. Intended for the blockchain integration (event listener); it is
   * deliberately not exposed over HTTP.
   */
  async confirmRecord(
    recordId: string,
    confirmation: { blockNumber: bigint },
    db?: Db,
  ) {
    const run = async (tx: Db) => {
      const updated = await tx.escrowRecord.updateMany({
        where: { id: recordId, status: 'PENDING_CONFIRMATION' },
        data: {
          status: 'CONFIRMED',
          blockNumber: confirmation.blockNumber,
          confirmedAt: new Date(),
        },
      });
      if (updated.count !== 1)
        throw new ConflictException(
          'Escrow record is not pending confirmation',
        );
      const record = await tx.escrowRecord.findUniqueOrThrow({
        where: { id: recordId },
      });
      await this.audit.record(tx, {
        actorId: null,
        action: 'escrow.record_confirmed',
        entityType: 'EscrowRecord',
        entityId: recordId,
        metadata: { blockNumber: confirmation.blockNumber.toString() },
      });
      return this.recomputeFunding(tx, record.commitmentId);
    };
    return db ? run(db) : this.prisma.client.$transaction(run);
  }

  async recomputeFunding(db: Db, commitmentId: string) {
    const commitment = await db.commitment.findUniqueOrThrow({
      where: { id: commitmentId },
    });
    const sums = await db.escrowRecord.groupBy({
      by: ['type'],
      where: { commitmentId, status: 'CONFIRMED' },
      _sum: { amount: true },
    });
    const total = (type: string) =>
      sums.find((s) => s.type === type)?._sum.amount ?? new Prisma.Decimal(0);
    const deposited = total('DEPOSIT');
    const released = total('RELEASE');
    const refunded = total('REFUND');
    const held = Prisma.Decimal.max(
      deposited.minus(released).minus(refunded),
      0,
    );

    let fundingStatus: FundingStatus;
    if (released.gt(0) && held.eq(0)) fundingStatus = 'RELEASED';
    else if (refunded.gt(0) && held.eq(0)) fundingStatus = 'REFUNDED';
    else if (held.gte(commitment.amount)) fundingStatus = 'FUNDED';
    else if (held.gt(0)) fundingStatus = 'PARTIALLY_FUNDED';
    else fundingStatus = 'UNFUNDED';

    return db.commitment.update({
      where: { id: commitmentId },
      data: { fundedAmount: held, fundingStatus },
    });
  }
}
