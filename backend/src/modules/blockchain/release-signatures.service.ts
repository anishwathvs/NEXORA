import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  verifyTypedData,
  type TypedDataDomain,
  type TypedDataField,
} from 'ethers';
import type { Commitment } from '../../generated/prisma/client.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { AuditService, type Db } from '../../common/audit/audit.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ChainClientService } from './chain-client.service.js';
import { lower, uuidToBytes32 } from './chain-ids.js';

export const RELEASE_APPROVAL_TYPES: { ReleaseApproval: TypedDataField[] } = {
  ReleaseApproval: [
    { name: 'commitmentId', type: 'uint256' },
    { name: 'migrationRef', type: 'bytes32' },
    { name: 'recipient', type: 'address' },
    { name: 'token', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
};

export interface ReleaseApprovalMessage {
  commitmentId: string;
  migrationRef: string;
  recipient: string;
  token: string;
  amount: string;
  deadline: string;
}

export interface ReleaseTypedData {
  domain: Required<
    Pick<TypedDataDomain, 'name' | 'version' | 'verifyingContract'>
  > & {
    chainId: number;
  };
  types: typeof RELEASE_APPROVAL_TYPES;
  primaryType: 'ReleaseApproval';
  message: ReleaseApprovalMessage;
}

type LinkedCommitment = Commitment & {
  onchainId: bigint;
  onchainAmount: string;
};

/**
 * EIP-712 ReleaseApproval signatures (docs/blockchain-integration.md).
 *
 * The message carries the registered recipient, token and amount, so an
 * approver signs exactly the payout the EscrowManager will make. Signatures
 * are verified here on receipt (signer = the approver's own wallet, and a
 * registered approver), and again by the EscrowManager on release.
 */
@Injectable()
export class ReleaseSignaturesService {
  private readonly recipientCache = new Map<string, string>();

  constructor(
    private readonly chain: ChainClientService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  isLinked(commitment: Commitment): commitment is LinkedCommitment {
    return (
      commitment.onchainId !== null &&
      commitment.onchainChainId === this.chain.chainId &&
      commitment.onchainAmount !== null
    );
  }

  /** Throws 409 unless the commitment can be settled on-chain right now. */
  assertSignable(
    commitment: Commitment,
  ): asserts commitment is LinkedCommitment {
    if (!this.isLinked(commitment))
      throw new ConflictException('The commitment is not registered on-chain');
    if (!this.chain.enabled)
      throw new ConflictException(
        'Blockchain integration is disabled on this server',
      );
    if (
      commitment.onchainStatus !== 'TRIGGERED' ||
      !commitment.settlementExpiresAt
    )
      throw new ConflictException(
        `The commitment is ${commitment.onchainStatus ?? 'not registered'} on-chain; release approvals can be signed once it is TRIGGERED on-chain`,
      );
    if (commitment.settlementExpiresAt.getTime() <= Date.now())
      throw new ConflictException('The on-chain settlement window has closed');
  }

  async typedData(
    commitment: Commitment,
    migrationPrId: string,
  ): Promise<ReleaseTypedData> {
    this.assertSignable(commitment);
    return {
      domain: {
        name: 'NEXORA Escrow',
        version: '1',
        chainId: this.chain.chainId,
        verifyingContract: this.chain.escrowAddress,
      },
      types: RELEASE_APPROVAL_TYPES,
      primaryType: 'ReleaseApproval',
      message: {
        commitmentId: commitment.onchainId.toString(),
        migrationRef: uuidToBytes32(migrationPrId),
        recipient: await this.registeredRecipient(commitment.onchainId),
        token: commitment.tokenAddress!,
        amount: commitment.onchainAmount,
        deadline: Math.floor(
          commitment.settlementExpiresAt!.getTime() / 1000,
        ).toString(),
      },
    };
  }

  /**
   * Verifies a signature for `user` and stores it. Call inside the approval
   * transaction (`db`) so an approval is never recorded without it.
   */
  async verifyAndStore(
    db: Db,
    input: {
      commitment: Commitment;
      migrationPrId: string;
      user: AuthUser;
      signature: string;
    },
  ) {
    const { commitment, migrationPrId, user } = input;
    const typed = await this.typedData(commitment, migrationPrId);
    const wallet = lower(user.walletAddress);
    if (!(commitment as LinkedCommitment).onchainApprovers.includes(wallet))
      throw new ForbiddenException(
        'Your wallet is not one of the approvers registered on-chain for this commitment',
      );
    let recovered: string;
    try {
      recovered = lower(
        verifyTypedData(
          typed.domain,
          RELEASE_APPROVAL_TYPES,
          typed.message,
          input.signature,
        ),
      );
    } catch {
      throw new BadRequestException(
        'releaseSignature is not a valid EIP-712 signature',
      );
    }
    if (recovered !== wallet)
      throw new BadRequestException(
        'releaseSignature was not produced by your wallet for this release',
      );
    const stored = await db.releaseSignature.upsert({
      where: { migrationPrId_signer: { migrationPrId, signer: wallet } },
      create: {
        migrationPrId,
        commitmentId: commitment.id,
        approverId: user.id,
        signer: wallet,
        signature: input.signature,
        deadline: BigInt(typed.message.deadline),
      },
      update: {
        signature: input.signature,
        deadline: BigInt(typed.message.deadline),
      },
    });
    await this.audit.record(db, {
      actorId: user.id,
      action: 'release_signature.recorded',
      entityType: 'ReleaseSignature',
      entityId: stored.id,
      metadata: {
        migrationPrId,
        commitmentId: commitment.id,
        signer: wallet,
        deadline: typed.message.deadline,
      },
    });
    return stored;
  }

  /**
   * Everything needed to call EscrowManager.release for an execution:
   * the still-valid signatures of registered approvers, signers ascending.
   */
  async releasePackage(executionId: string) {
    const execution = await this.prisma.client.execution.findUnique({
      where: { id: executionId },
      include: { commitment: true },
    });
    if (!execution)
      throw new NotFoundException(`Execution ${executionId} not found`);
    const { commitment } = execution;
    const blockers: string[] = [];
    if (!execution.migrationPrId)
      blockers.push('The execution has no migration');
    if (!this.isLinked(commitment))
      blockers.push('The commitment is not registered on-chain');
    else if (commitment.onchainStatus !== 'TRIGGERED')
      blockers.push(`The commitment is ${commitment.onchainStatus} on-chain`);
    if (execution.status !== 'PENDING' && execution.status !== 'SUBMITTED')
      blockers.push(`The execution is ${execution.status}`);
    if (commitment.fundingStatus !== 'FUNDED')
      blockers.push(
        `The escrow is ${commitment.fundingStatus.replaceAll('_', ' ').toLowerCase()}`,
      );
    if (
      blockers.length > 0 ||
      !this.isLinked(commitment) ||
      !execution.migrationPrId
    ) {
      return {
        ready: false,
        blockers,
        executionId,
        signatures: [],
        call: null,
      };
    }

    const typed = await this.typedData(
      commitment,
      execution.migrationPrId,
    ).catch((error: Error) => {
      blockers.push(error.message);
      return null;
    });
    if (!typed)
      return {
        ready: false,
        blockers,
        executionId,
        signatures: [],
        call: null,
      };

    const now = BigInt(Math.floor(Date.now() / 1000));
    const rows = await this.prisma.client.releaseSignature.findMany({
      where: { migrationPrId: execution.migrationPrId, deadline: { gt: now } },
    });
    const valid = rows
      .filter((r) => commitment.onchainApprovers.includes(r.signer))
      .filter((r) => r.deadline.toString() === typed.message.deadline)
      .filter((r) => {
        try {
          return (
            lower(
              verifyTypedData(
                typed.domain,
                RELEASE_APPROVAL_TYPES,
                typed.message,
                r.signature,
              ),
            ) === r.signer
          );
        } catch {
          return false;
        }
      })
      .sort((a, b) => (BigInt(a.signer) < BigInt(b.signer) ? -1 : 1));
    if (valid.length < commitment.requiredApprovals)
      blockers.push(
        `${valid.length} of ${commitment.requiredApprovals} required approval signature(s) collected`,
      );
    return {
      ready: blockers.length === 0,
      blockers,
      executionId,
      signatures: valid.map((r) => ({
        signer: r.signer,
        signature: r.signature,
      })),
      typedData: typed,
      call:
        blockers.length === 0
          ? {
              contract: this.chain.escrowAddress,
              function: 'release',
              args: {
                commitmentId: typed.message.commitmentId,
                migrationRef: typed.message.migrationRef,
                deadline: typed.message.deadline,
                signers: valid.map((r) => r.signer),
                signatures: valid.map((r) => r.signature),
              },
            }
          : null,
    };
  }

  private async registeredRecipient(onchainId: bigint): Promise<string> {
    const key = `${this.chain.chainId}:${onchainId.toString()}`;
    const cached = this.recipientCache.get(key);
    if (cached) return cached;
    // Read from the registry: the recipient is immutable once registered,
    // while the off-chain payout address may change later.
    const c = await this.chain.withTimeout(
      this.chain.registry().getFunction('getCommitment')(onchainId),
    );
    const recipient = lower(c.recipient as string);
    this.recipientCache.set(key, recipient);
    return recipient;
  }
}
