import { ConflictException, Injectable } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { TERMINAL_STATUSES } from '../commitments/commitment-rules.js';
import { CommitmentsService } from '../commitments/commitments.service.js';
import { ChainClientService } from './chain-client.service.js';
import { lower, toBaseUnits, uuidToBytes32 } from './chain-ids.js';
import { RegistrationVerifierService } from './registration-verifier.service.js';

const MAX_APPROVERS = 20; // CommitmentRegistry.MAX_APPROVERS

/** Read models for the sponsor's wallet flow and the on-chain activity view. */
@Injectable()
export class OnchainCommitmentsService {
  constructor(
    private readonly chain: ChainClientService,
    private readonly prisma: PrismaService,
    private readonly commitments: CommitmentsService,
    private readonly verifier: RegistrationVerifierService,
  ) {}

  /**
   * CommitmentRegistry.register parameters for the sponsor to sign in their
   * own wallet. The listener links the result only after re-verifying it.
   */
  async registrationParams(
    commitmentId: string,
    user: AuthUser,
    parentCommitmentId?: string,
    parentMilestone = 0,
  ) {
    const commitment = await this.commitments.getRaw(commitmentId);
    await this.commitments.assertSponsorAccess(commitment, user);
    if (!this.chain.enabled)
      throw new ConflictException(
        'Blockchain integration is disabled on this server',
      );
    if (commitment.onchainId !== null)
      throw new ConflictException(
        `Already registered on-chain as commitment ${commitment.onchainId.toString()}`,
      );
    if (TERMINAL_STATUSES.includes(commitment.status))
      throw new ConflictException(
        `Cannot register a ${commitment.status} commitment`,
      );

    const blockers: string[] = [];
    const downstream = await this.prisma.client.project.findUniqueOrThrow({
      where: { id: commitment.downstreamProjectId },
      select: { payoutAddress: true },
    });
    const recipient = commitment.recipientAddress ?? downstream.payoutAddress;
    if (!recipient)
      blockers.push(
        'Set a recipient address, or a payout address on the downstream project',
      );
    let token: { address: string; decimals: number; symbol: string } | null =
      null;
    let amount: string | null = null;
    const milestoneRows = await this.prisma.client.milestone.findMany({
      where: { commitmentId },
      orderBy: { index: 'asc' },
    });
    let milestones:
      | {
          title: string;
          amount: string;
          settlementWindow: string;
          requiredApprovals: number;
        }[]
      | null = null;
    if (!commitment.tokenAddress) {
      blockers.push('Set the token contract address of the commitment');
    } else {
      try {
        const contract = this.chain.token(commitment.tokenAddress);
        const decimals = await this.chain.tokenDecimals(
          commitment.tokenAddress,
        );
        const symbol = String(
          await this.chain.withTimeout(contract.getFunction('symbol')()),
        );
        token = { address: commitment.tokenAddress, decimals, symbol };
        amount = toBaseUnits(commitment.amount.toFixed(), decimals).toString();
        milestones = milestoneRows.map((m) => ({
          title: m.title,
          amount: toBaseUnits(m.amount.toFixed(), decimals).toString(),
          settlementWindow: (m.deadlineDays * 86_400).toString(),
          requiredApprovals: m.requiredApprovals,
        }));
      } catch (error) {
        blockers.push(
          `Token ${commitment.tokenAddress}: ${this.chain.describe(error)}`,
        );
      }
    }
    const approvers = await this.verifier.eligibleApproverWallets(commitment);
    if (approvers.length < commitment.requiredApprovals)
      blockers.push(
        `Only ${approvers.length} eligible approver(s) for ${commitment.requiredApprovals} required approval(s)`,
      );
    if (approvers.length > MAX_APPROVERS)
      blockers.push(`More than ${MAX_APPROVERS} eligible approvers`);

    // On-chain parent: a linked commitment whose downstream is this upstream.
    let parentId = '0';
    const parents =
      commitment.triggerEventType === 'MIGRATION_COMPLETED'
        ? await this.prisma.client.commitment.findMany({
            where: {
              onchainChainId: this.chain.chainId,
              onchainId: { not: null },
              downstreamProjectId: commitment.upstreamProjectId,
              onchainStatus: { notIn: ['CANCELLED', 'EXPIRED'] },
            },
            select: {
              id: true,
              title: true,
              onchainId: true,
              onchainStatus: true,
              milestones: {
                orderBy: { index: 'asc' },
                select: { index: true, title: true, amount: true, status: true },
              },
            },
            orderBy: { createdAt: 'asc' },
          })
        : [];
    if (parentCommitmentId) {
      const chosen = parents.find((p) => p.id === parentCommitmentId);
      if (!chosen)
        blockers.push(
          'The chosen parent is not a linked commitment on this upstream',
        );
      else parentId = chosen.onchainId!.toString();
    } else if (parents.length === 1) {
      parentId = parents[0].onchainId!.toString();
    }
    const parent = parents.find((p) => p.onchainId!.toString() === parentId);
    if (parentMilestone !== 0) {
      if (!parent)
        blockers.push('A parent milestone needs an on-chain parent');
      else if (parentMilestone > parent.milestones.length)
        blockers.push(
          `The parent has ${parent.milestones.length} milestone(s); milestone ${parentMilestone} does not exist`,
        );
    }

    return {
      ready: blockers.length === 0,
      blockers,
      chainId: this.chain.chainId,
      contract: this.chain.registryAddress,
      escrow: this.chain.escrowAddress,
      owner: lower(user.walletAddress),
      token,
      parentCandidates: parents.map((p) => ({
        ...p,
        onchainId: p.onchainId!.toString(),
        milestones: p.milestones.map((m) => ({ ...m, amount: m.amount.toFixed() })),
      })),
      /**
       * `register` for a single milestone (unchanged v1 call), otherwise
       * `registerWithMilestones(params, milestones, parentMilestone)` with the
       * commitment-level settlementWindow and requiredApprovals set to 0.
       */
      function:
        milestoneRows.length === 1 && parentMilestone === 0
          ? ('register' as const)
          : ('registerWithMilestones' as const),
      params:
        blockers.length === 0
          ? {
              offchainId: uuidToBytes32(commitment.id),
              sponsorProjectId: uuidToBytes32(commitment.sponsorProjectId),
              upstreamProjectId: uuidToBytes32(commitment.upstreamProjectId),
              downstreamProjectId: uuidToBytes32(
                commitment.downstreamProjectId,
              ),
              token: commitment.tokenAddress!,
              recipient: lower(recipient!),
              amount: amount!,
              settlementWindow: (commitment.deadlineDays * 86_400).toString(),
              requiredApprovals: commitment.requiredApprovals,
              approvers,
              parentId,
            }
          : null,
      milestones: blockers.length === 0 ? milestones : null,
      parentMilestone: parentId === '0' ? 0 : parentMilestone,
    };
  }

  /** On-chain link, processed logs and backend transactions of a commitment. */
  async activity(commitmentId: string) {
    const commitment = await this.commitments.getRaw(commitmentId);
    const [logs, transactions] = await Promise.all([
      this.prisma.client.processedLog.findMany({
        where: { commitmentId },
        orderBy: [{ blockNumber: 'asc' }, { logIndex: 'asc' }],
        take: 200,
      }),
      this.prisma.client.chainTransaction.findMany({
        where: { commitmentId },
        orderBy: { createdAt: 'asc' },
        take: 100,
      }),
    ]);
    return {
      chainId: this.chain.chainId,
      enabled: this.chain.enabled,
      linked: commitment.onchainId !== null,
      onchain: {
        chainId: commitment.onchainChainId,
        id: commitment.onchainId,
        owner: commitment.onchainOwner,
        status: commitment.onchainStatus,
        approvers: commitment.onchainApprovers,
        amount: commitment.onchainAmount,
        parentId: commitment.onchainParentId,
        parentMilestone: commitment.onchainParentMilestone,
        registeredTxHash: commitment.onchainRegisteredTxHash,
        linkedAt: commitment.onchainLinkedAt,
        settlementExpiresAt: commitment.settlementExpiresAt,
      },
      logs,
      transactions,
    };
  }
}
