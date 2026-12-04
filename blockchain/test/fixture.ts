import { network } from 'hardhat';
import type { CommitmentRegistry } from '../types/ethers-contracts/index.js';
import { ids, signRelease, sortBySigner } from './helpers.js';

export type RegisterOverrides = Partial<CommitmentRegistry.RegisterParamsStruct>;

export const connection = await network.create();
export const { ethers, networkHelpers } = connection;

export const DAY = 24n * 60n * 60n;
export const USDC = (n: number | bigint) => BigInt(n) * 10n ** 6n;
export const AMOUNT = USDC(1500);

export enum Status {
  None,
  Registered,
  Active,
  Triggered,
  Executed,
  Cancelled,
  Expired,
}
export enum TriggerSource {
  Owner,
  Oracle,
  ParentExecuted,
}
export enum MilestoneStatus {
  None,
  Pending,
  Open,
  Released,
  Expired,
}
export enum RefundReason {
  Cancelled,
  Expired,
}

export async function deployNexora() {
  const [admin, oracle, sponsor, approverA, approverB, approverC, recipient, stranger, relayer] =
    await ethers.getSigners();

  const registry = await ethers.deployContract('CommitmentRegistry', [admin.address]);
  const escrow = await ethers.deployContract('EscrowManager', [admin.address, await registry.getAddress()]);
  await registry.bindEscrowManager(await escrow.getAddress());
  await registry.grantRole(await registry.TRIGGER_ROLE(), oracle.address);

  const token = await ethers.deployContract('MockERC20', ['NEXORA Test USD', 'tUSD', 6, USDC(1_000_000), admin.address]);
  await token.mint(sponsor.address, USDC(100_000));
  await token.connect(sponsor).approve(await escrow.getAddress(), ethers.MaxUint256);

  const { chainId } = await ethers.provider.getNetwork();
  const approvers = [approverA, approverB, approverC];

  function params(overrides: RegisterOverrides = {}): CommitmentRegistry.RegisterParamsStruct {
    return {
      offchainId: ids.commitment,
      sponsorProjectId: ids.sponsorProject,
      upstreamProjectId: ids.upstreamProject,
      downstreamProjectId: ids.downstreamProject,
      token: overrides.token ?? token.target,
      recipient: recipient.address,
      amount: AMOUNT,
      settlementWindow: 30n * DAY,
      requiredApprovals: 2,
      approvers: approvers.map((a) => a.address),
      parentId: 0n,
      ...overrides,
    };
  }

  /** Registers a commitment as the sponsor and returns its id. */
  async function register(overrides: RegisterOverrides = {}, owner = sponsor) {
    const p = params(overrides);
    const id = await registry.connect(owner).register.staticCall(p);
    await registry.connect(owner).register(p);
    return id;
  }

  /** Registered → Active → funded → Triggered (by the oracle). */
  async function triggeredAndFunded(overrides: RegisterOverrides = {}) {
    const id = await register(overrides);
    await registry.connect(sponsor).activate(id);
    await escrow.connect(sponsor).deposit(id, (overrides.amount as bigint | undefined) ?? AMOUNT);
    await registry.connect(oracle).trigger(id, ids.event);
    return id;
  }

  async function approvals(
    commitmentId: bigint,
    signers = [approverA, approverB],
    overrides: Partial<{ milestoneIndex: bigint; migrationRef: string; recipient: string; amount: bigint; deadline: bigint; token: string; escrowAddress: typeof escrow }> = {},
  ) {
    const deadline = overrides.deadline ?? BigInt(await networkHelpers.time.latest()) + DAY;
    const approval = {
      commitmentId,
      milestoneIndex: overrides.milestoneIndex ?? 0n,
      migrationRef: overrides.migrationRef ?? ids.migration,
      recipient: overrides.recipient ?? recipient.address,
      token: overrides.token ?? (token.target as string),
      amount: overrides.amount ?? AMOUNT,
      deadline,
    };
    const entries = await Promise.all(
      signers.map(async (s) => ({
        signer: s.address,
        signature: await signRelease(s, overrides.escrowAddress ?? escrow, chainId, approval),
      })),
    );
    return { deadline, ...sortBySigner(entries) };
  }

  /** Registers a milestone commitment as the sponsor and returns its id. */
  async function registerMilestones(
    milestones: { amount: bigint; settlementWindow: bigint; requiredApprovals: number }[],
    overrides: RegisterOverrides = {},
    parentMilestone = 0n,
    owner = sponsor,
  ) {
    const p = params({
      amount: milestones.reduce((sum, m) => sum + m.amount, 0n),
      settlementWindow: 0n,
      requiredApprovals: 0,
      ...overrides,
    });
    const id = await registry.connect(owner).registerWithMilestones.staticCall(p, milestones, parentMilestone);
    await registry.connect(owner).registerWithMilestones(p, milestones, parentMilestone);
    return id;
  }

  /** Deposited = released + refunded + held, and the token balance covers held. */
  async function expectInvariant(commitmentId: bigint) {
    const a = await escrow.accountOf(commitmentId);
    const held = await escrow.heldBalance(commitmentId);
    if (a.deposited !== a.released + a.refunded + held) {
      throw new Error(`invariant broken: ${a.deposited} != ${a.released} + ${a.refunded} + ${held}`);
    }
    return { deposited: a.deposited, released: a.released, refunded: a.refunded, held };
  }

  return {
    registerMilestones,
    expectInvariant,
    admin,
    oracle,
    sponsor,
    approverA,
    approverB,
    approverC,
    recipient,
    stranger,
    relayer,
    registry,
    escrow,
    token,
    chainId,
    params,
    register,
    triggeredAndFunded,
    approvals,
  };
}
