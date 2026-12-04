import { Injectable } from '@nestjs/common';
import type { Commitment } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { TERMINAL_STATUSES } from '../commitments/commitment-rules.js';
import { ChainClientService } from './chain-client.service.js';
import { bytes32ToUuid, lower, toBaseUnits } from './chain-ids.js';

const DAY_SECONDS = 86_400n;

/** On-chain registration as read from CommitmentRegistry at a given block. */
export interface OnchainRegistration {
  id: bigint;
  owner: string;
  status: number;
  token: string;
  recipient: string;
  amount: bigint;
  settlementWindow: bigint;
  requiredApprovals: number;
  parentId: bigint;
  parentMilestone: number;
  milestones: {
    amount: bigint;
    settlementWindow: bigint;
    requiredApprovals: number;
  }[];
  offchainId: string;
  sponsorProjectId: string;
  upstreamProjectId: string;
  downstreamProjectId: string;
  approvers: string[];
}

export type RegistrationVerdict =
  | { ok: true; commitment: Commitment; registration: OnchainRegistration }
  | {
      ok: false;
      commitment: Commitment | null;
      registration: OnchainRegistration;
      reasons: string[];
    };

/**
 * Decides whether an on-chain registration may be linked to an off-chain
 * commitment. Anyone can register any `offchainId` under their own wallet, so
 * nothing is linked unless every term matches (docs/blockchain-integration.md,
 * "Registration verification"). This prevents squatting and mismatches.
 */
@Injectable()
export class RegistrationVerifierService {
  constructor(
    private readonly chain: ChainClientService,
    private readonly prisma: PrismaService,
  ) {}

  async read(id: bigint, blockNumber: number): Promise<OnchainRegistration> {
    const registry = this.chain.registry();
    const at = { blockTag: blockNumber };
    const [c, approvers, milestones] = await Promise.all([
      this.chain.withTimeout(registry.getFunction('getCommitment')(id, at)),
      this.chain.withTimeout(registry.getFunction('approversOf')(id, at)),
      this.chain.withTimeout(registry.getFunction('milestonesOf')(id, at)),
    ]);
    return {
      id,
      owner: lower(c.owner),
      status: Number(c.status),
      token: lower(c.token),
      recipient: lower(c.recipient),
      amount: BigInt(c.amount),
      settlementWindow: BigInt(c.settlementWindow),
      requiredApprovals: Number(c.requiredApprovals),
      parentId: BigInt(c.parentId),
      parentMilestone: Number(c.parentMilestone),
      milestones: (
        milestones as {
          amount: bigint;
          settlementWindow: bigint;
          requiredApprovals: bigint;
        }[]
      ).map((m) => ({
        amount: BigInt(m.amount),
        settlementWindow: BigInt(m.settlementWindow),
        requiredApprovals: Number(m.requiredApprovals),
      })),
      offchainId: String(c.offchainId),
      sponsorProjectId: String(c.sponsorProjectId),
      upstreamProjectId: String(c.upstreamProjectId),
      downstreamProjectId: String(c.downstreamProjectId),
      approvers: (approvers as string[]).map(lower),
    };
  }

  async verify(id: bigint, blockNumber: number): Promise<RegistrationVerdict> {
    const registration = await this.read(id, blockNumber);
    const reasons: string[] = [];
    const fail = (commitment: Commitment | null): RegistrationVerdict => ({
      ok: false,
      commitment,
      registration,
      reasons,
    });

    const offchainId = bytes32ToUuid(registration.offchainId);
    if (!offchainId) {
      reasons.push('offchainId is not a NEXORA commitment id');
      return fail(null);
    }
    const db = this.prisma.client;
    const commitment = await db.commitment.findUnique({
      where: { id: offchainId },
    });
    if (!commitment) {
      reasons.push(`No commitment ${offchainId}`);
      return fail(null);
    }

    // Link state and lifecycle.
    if (commitment.onchainId !== null) {
      reasons.push(
        `Commitment is already linked to on-chain id ${commitment.onchainId.toString()} on chain ${commitment.onchainChainId}`,
      );
    }
    if (TERMINAL_STATUSES.includes(commitment.status))
      reasons.push(`Commitment is ${commitment.status}`);

    // Sponsor ownership: the registering wallet maintains the sponsor project.
    const owner = await db.user.findUnique({
      where: { walletAddress: registration.owner },
      select: { id: true },
    });
    const ownerMaintains =
      owner &&
      (await db.maintainer.count({
        where: { projectId: commitment.sponsorProjectId, userId: owner.id },
      })) > 0;
    if (!ownerMaintains)
      reasons.push(
        `Owner ${registration.owner} is not a maintainer of the sponsor project`,
      );

    // Project relationships.
    const projects: [string, string, string][] = [
      [
        'sponsorProjectId',
        registration.sponsorProjectId,
        commitment.sponsorProjectId,
      ],
      [
        'upstreamProjectId',
        registration.upstreamProjectId,
        commitment.upstreamProjectId,
      ],
      [
        'downstreamProjectId',
        registration.downstreamProjectId,
        commitment.downstreamProjectId,
      ],
    ];
    for (const [field, onchain, offchain] of projects) {
      if (bytes32ToUuid(onchain) !== offchain)
        reasons.push(`${field} does not match`);
    }

    // Token and amount (converted with the token's decimals).
    if (!commitment.tokenAddress) {
      reasons.push('The commitment has no token address');
    } else if (commitment.tokenAddress !== registration.token) {
      reasons.push(
        `token ${registration.token} does not match ${commitment.tokenAddress}`,
      );
    } else {
      try {
        const decimals = await this.chain.tokenDecimals(registration.token);
        const expected = toBaseUnits(commitment.amount.toFixed(), decimals);
        if (expected !== registration.amount)
          reasons.push(
            `amount ${registration.amount.toString()} does not match ${expected.toString()} base units`,
          );
      } catch (error) {
        reasons.push(`amount cannot be checked: ${this.chain.describe(error)}`);
      }
    }

    // Recipient.
    const downstream = await db.project.findUniqueOrThrow({
      where: { id: commitment.downstreamProjectId },
      select: { payoutAddress: true },
    });
    const recipient = commitment.recipientAddress ?? downstream.payoutAddress;
    if (!recipient) reasons.push('The commitment has no recipient address');
    else if (lower(recipient) !== registration.recipient)
      reasons.push(
        `recipient ${registration.recipient} does not match ${lower(recipient)}`,
      );

    // Approval rules.
    if (registration.requiredApprovals !== commitment.requiredApprovals)
      reasons.push(
        `requiredApprovals ${registration.requiredApprovals} does not match ${commitment.requiredApprovals}`,
      );
    const window = BigInt(commitment.deadlineDays) * DAY_SECONDS;
    if (registration.settlementWindow !== window)
      reasons.push(
        `settlementWindow ${registration.settlementWindow.toString()}s does not match ${window.toString()}s (${commitment.deadlineDays} days)`,
      );
    reasons.push(
      ...(await this.checkApprovers(commitment, registration.approvers)),
    );
    reasons.push(...(await this.checkMilestones(commitment, registration)));

    // Parent linkage (on-chain chain reaction).
    if (registration.parentId !== 0n) {
      const parent = await db.commitment.findUnique({
        where: {
          onchainChainId_onchainId: {
            onchainChainId: this.chain.chainId,
            onchainId: registration.parentId,
          },
        },
      });
      if (!parent) {
        reasons.push(
          `parentId ${registration.parentId.toString()} is not a linked commitment`,
        );
      } else if (parent.downstreamProjectId !== commitment.upstreamProjectId) {
        reasons.push(
          "The parent's downstream project is not this commitment's upstream project",
        );
      }
      else if (registration.parentMilestone > 0) {
        const count = await db.milestone.count({ where: { commitmentId: parent.id } });
        if (registration.parentMilestone > count)
          reasons.push(
            `parentMilestone ${registration.parentMilestone} exceeds the parent's ${count} milestone(s)`,
          );
      }
      if (commitment.triggerEventType !== 'MIGRATION_COMPLETED')
        reasons.push(
          'Only MIGRATION_COMPLETED commitments may have an on-chain parent',
        );
    }

    return reasons.length === 0
      ? { ok: true, commitment, registration }
      : fail(commitment);
  }

  /**
   * The registered milestone plan must equal the off-chain one: same count,
   * and per milestone the same amount (in token base units), settlement
   * window and approval threshold.
   */
  async checkMilestones(
    commitment: Commitment,
    registration: OnchainRegistration,
  ): Promise<string[]> {
    const milestones = await this.prisma.client.milestone.findMany({
      where: { commitmentId: commitment.id },
      orderBy: { index: 'asc' },
    });
    if (milestones.length !== registration.milestones.length)
      return [
        `${registration.milestones.length} milestone(s) registered, ${milestones.length} expected`,
      ];
    const reasons: string[] = [];
    let decimals: number | null = null;
    if (commitment.tokenAddress === registration.token) {
      try {
        decimals = await this.chain.tokenDecimals(registration.token);
      } catch {
        decimals = null; // reported by the amount check
      }
    }
    milestones.forEach((m, i) => {
      const onchain = registration.milestones[i];
      if (decimals !== null) {
        const expected = toBaseUnits(m.amount.toFixed(), decimals);
        if (expected !== onchain.amount)
          reasons.push(
            `milestone ${i + 1} amount ${onchain.amount.toString()} does not match ${expected.toString()} base units`,
          );
      }
      const window = BigInt(m.deadlineDays) * DAY_SECONDS;
      if (onchain.settlementWindow !== window)
        reasons.push(
          `milestone ${i + 1} settlementWindow ${onchain.settlementWindow.toString()}s does not match ${window.toString()}s`,
        );
      if (onchain.requiredApprovals !== m.requiredApprovals)
        reasons.push(
          `milestone ${i + 1} requiredApprovals ${onchain.requiredApprovals} does not match ${m.requiredApprovals}`,
        );
    });
    return reasons;
  }

  /**
   * Every approver must be the wallet of an upstream or sponsor maintainer who
   * does not maintain the downstream project (the authorizeReviewer rule).
   */
  async checkApprovers(
    commitment: Commitment,
    approvers: string[],
  ): Promise<string[]> {
    const reasons: string[] = [];
    if (approvers.length < commitment.requiredApprovals)
      reasons.push('Fewer approvers than required approvals');
    if (new Set(approvers).size !== approvers.length)
      reasons.push('Duplicate approvers');
    const eligible = new Set(await this.eligibleApproverWallets(commitment));
    for (const approver of approvers) {
      if (!eligible.has(approver))
        reasons.push(
          `Approver ${approver} is not an upstream or sponsor maintainer independent of the downstream project`,
        );
    }
    return reasons;
  }

  async eligibleApproverWallets(
    commitment: Pick<
      Commitment,
      'upstreamProjectId' | 'sponsorProjectId' | 'downstreamProjectId'
    >,
  ): Promise<string[]> {
    const db = this.prisma.client;
    const reviewers = await db.maintainer.findMany({
      where: {
        projectId: {
          in: [commitment.upstreamProjectId, commitment.sponsorProjectId],
        },
      },
      select: { userId: true, user: { select: { walletAddress: true } } },
    });
    const downstream = new Set(
      (
        await db.maintainer.findMany({
          where: { projectId: commitment.downstreamProjectId },
          select: { userId: true },
        })
      ).map((m) => m.userId),
    );
    return [
      ...new Set(
        reviewers
          .filter((r) => !downstream.has(r.userId))
          .map((r) => lower(r.user.walletAddress)),
      ),
    ].sort();
  }
}
