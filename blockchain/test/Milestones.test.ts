import { expect } from 'chai';
import { anyValue } from '@nomicfoundation/hardhat-ethers-chai-matchers/withArgs';
import { DAY, deployNexora, ethers, MilestoneStatus, networkHelpers, RefundReason, Status, TriggerSource, USDC } from './fixture.js';
import { ids, uuidToBytes32 } from './helpers.js';

const { loadFixture, time } = networkHelpers;

const M0 = { amount: USDC(600), settlementWindow: 30n * DAY, requiredApprovals: 1 };
const M1 = { amount: USDC(400), settlementWindow: 10n * DAY, requiredApprovals: 2 };
const TOTAL = M0.amount + M1.amount;
const ref2 = uuidToBytes32('7c3e9a1b-3333-4c5d-8e6f-000000000003');

describe('Milestones (v2)', function () {
  /** Two-milestone commitment: activated, `deposit` funded, triggered by the oracle. */
  async function setup(deposit: bigint) {
    const base = await deployNexora();
    const { registerMilestones, registry, escrow, sponsor, oracle } = base;
    const id = await registerMilestones([M0, M1]);
    await registry.connect(sponsor).activate(id);
    if (deposit > 0n) await escrow.connect(sponsor).deposit(id, deposit);
    await registry.connect(oracle).trigger(id, ids.event);
    return { ...base, id };
  }
  async function twoMilestones() {
    return setup(TOTAL);
  }
  async function partlyFunded600() {
    return setup(M0.amount);
  }
  async function partlyFunded700() {
    return setup(USDC(700));
  }

  describe('registration', function () {
    it('stores the plan, emits it, and derives the commitment window and threshold', async function () {
      const { registry, sponsor, params } = await loadFixture(deployNexora);
      const p = params({ amount: TOTAL, settlementWindow: 0n, requiredApprovals: 0 });
      await expect(registry.connect(sponsor).registerWithMilestones(p, [M0, M1], 0n))
        .to.emit(registry, 'CommitmentMilestonesSet')
        .withArgs(1n, [M0.amount, M1.amount], [M0.settlementWindow, M1.settlementWindow], [1, 2], 0n)
        .and.to.emit(registry, 'CommitmentApprovalRulesSet')
        .withArgs(1n, anyValue, 2, 30n * DAY);
      const c = await registry.getCommitment(1n);
      expect(c.milestoneCount).to.equal(2n);
      expect(c.amount).to.equal(TOTAL);
      const ms = await registry.milestonesOf(1n);
      expect(ms.map((m) => m.status)).to.deep.equal([BigInt(MilestoneStatus.Pending), BigInt(MilestoneStatus.Pending)]);
      expect(ms[1].requiredApprovals).to.equal(2n);
    });

    it('keeps register() as a single-milestone commitment', async function () {
      const { register, registry, params } = await loadFixture(deployNexora);
      const p = params();
      const id = await register();
      const ms = await registry.milestonesOf(id);
      expect(ms.length).to.equal(1);
      expect(ms[0].amount).to.equal(p.amount);
      expect(ms[0].settlementWindow).to.equal(p.settlementWindow);
      expect(ms[0].requiredApprovals).to.equal(BigInt(p.requiredApprovals));
    });

    it('rejects an allocation that does not add up, and invalid milestone terms', async function () {
      const { registry, sponsor, params } = await loadFixture(deployNexora);
      const p = params({ amount: TOTAL + 1n, settlementWindow: 0n, requiredApprovals: 0 });
      await expect(registry.connect(sponsor).registerWithMilestones(p, [M0, M1], 0n))
        .to.be.revertedWithCustomError(registry, 'MilestoneAllocationMismatch')
        .withArgs(TOTAL, TOTAL + 1n);
      const ok = params({ amount: TOTAL, settlementWindow: 0n, requiredApprovals: 0 });
      const bad = async (ms: (typeof M0)[], name: string, pp = ok, parentMilestone = 0n) =>
        expect(registry.connect(sponsor).registerWithMilestones(pp, ms, parentMilestone))
          .to.be.revertedWithCustomError(registry, 'InvalidParameter')
          .withArgs(name);
      await bad([], 'milestones');
      await bad(Array.from({ length: 11 }, () => ({ ...M0, amount: TOTAL / 10n })), 'milestones');
      await bad([{ ...M0, amount: 0n }, { ...M1, amount: TOTAL }], 'milestoneAmount');
      await bad([{ ...M0, settlementWindow: DAY - 1n }, M1], 'settlementWindow');
      await bad([M0, { ...M1, requiredApprovals: 4 }], 'requiredApprovals');
      await bad([M0, { ...M1, requiredApprovals: 0 }], 'requiredApprovals');
      await bad([M0, M1], 'settlementWindow', params({ amount: TOTAL, requiredApprovals: 0 }));
      await bad([M0, M1], 'requiredApprovals', params({ amount: TOTAL, settlementWindow: 0n }));
      await bad([M0, M1], 'parentMilestone', ok, 1n);
    });
  });

  describe('settlement', function () {
    it('opens every milestone at trigger with its own deadline', async function () {
      const { registry, id } = await loadFixture(twoMilestones);
      const c = await registry.getCommitment(id);
      const [m0, m1] = await registry.milestonesOf(id);
      expect(m0.status).to.equal(BigInt(MilestoneStatus.Open));
      expect(m0.expiresAt).to.equal(c.triggeredAt + M0.settlementWindow);
      expect(m1.expiresAt).to.equal(c.triggeredAt + M1.settlementWindow);
      expect(c.expiresAt).to.equal(m0.expiresAt);
    });

    it('releases milestones independently, with their own thresholds, and executes when all are released', async function () {
      const { approvals, approverA, escrow, registry, token, recipient, relayer, id, expectInvariant } = await loadFixture(twoMilestones);
      const s0 = await approvals(id, [approverA], { milestoneIndex: 0n, amount: M0.amount });
      await expect(escrow.connect(relayer).release(id, 0n, ids.migration, s0.deadline, s0.signers, s0.signatures))
        .to.emit(escrow, 'FundsReleased')
        .withArgs(id, ids.migration, recipient.address, 0n, token.target, M0.amount, s0.signers)
        .and.to.emit(registry, 'MilestoneReleased')
        .withArgs(id, 0n, ids.migration)
        .and.not.to.emit(registry, 'CommitmentExecuted');
      expect(await registry.statusOf(id)).to.equal(Status.Triggered);
      expect(await token.balanceOf(recipient.address)).to.equal(M0.amount);

      // Milestone 1 needs two approvers.
      const one = await approvals(id, [approverA], { milestoneIndex: 1n, migrationRef: ref2, amount: M1.amount });
      await expect(escrow.release(id, 1n, ref2, one.deadline, one.signers, one.signatures))
        .to.be.revertedWithCustomError(escrow, 'InsufficientApprovals')
        .withArgs(1n, 2n);
      const s1 = await approvals(id, undefined, { milestoneIndex: 1n, migrationRef: ref2, amount: M1.amount });
      await expect(escrow.release(id, 1n, ref2, s1.deadline, s1.signers, s1.signatures))
        .to.emit(registry, 'CommitmentExecuted')
        .withArgs(id, ref2, anyValue);
      const c = await registry.getCommitment(id);
      expect(c.status).to.equal(Status.Executed);
      expect(c.releasedMilestones).to.equal(2n);
      expect(await escrow.milestoneAccountOf(id, 1n)).to.deep.equal([M1.amount, 0n, 0n]);
      const acc = await expectInvariant(id);
      expect(acc.released).to.equal(TOTAL);
      expect(acc.held).to.equal(0n);
    });

    it('pays from partial funding and refuses a milestone the escrow cannot cover', async function () {
      const { approvals, escrow, sponsor, id, expectInvariant } = await loadFixture(partlyFunded600);
      const s1 = await approvals(id, undefined, { milestoneIndex: 1n, migrationRef: ref2, amount: M1.amount });
      // 600 held covers milestone 1 (400) …
      await escrow.release(id, 1n, ref2, s1.deadline, s1.signers, s1.signatures);
      // … leaving 200, short of milestone 0 (600).
      const s0 = await approvals(id, undefined, { milestoneIndex: 0n, amount: M0.amount });
      await expect(escrow.release(id, 0n, ids.migration, s0.deadline, s0.signers, s0.signatures))
        .to.be.revertedWithCustomError(escrow, 'InsufficientEscrow')
        .withArgs(id, USDC(200), M0.amount);
      await escrow.connect(sponsor).deposit(id, M1.amount);
      await escrow.release(id, 0n, ids.migration, s0.deadline, s0.signers, s0.signatures);
      await expectInvariant(id);
    });
  });

  describe('signature binding and replay', function () {
    it('rejects signatures for another milestone, recipient, amount, commitment or an unknown milestone', async function () {
      const { approvals, escrow, registry, stranger, registerMilestones, sponsor, oracle, id } = await loadFixture(twoMilestones);
      const forM1 = await approvals(id, undefined, { milestoneIndex: 1n, amount: M1.amount });
      await expect(escrow.release(id, 0n, ids.migration, forM1.deadline, forM1.signers, forM1.signatures)).to.be.revertedWithCustomError(
        escrow,
        'InvalidSignature',
      );
      const wrongRecipient = await approvals(id, undefined, { recipient: stranger.address, amount: M0.amount });
      await expect(
        escrow.release(id, 0n, ids.migration, wrongRecipient.deadline, wrongRecipient.signers, wrongRecipient.signatures),
      ).to.be.revertedWithCustomError(escrow, 'InvalidSignature');
      const wrongAmount = await approvals(id, undefined, { amount: TOTAL });
      await expect(
        escrow.release(id, 0n, ids.migration, wrongAmount.deadline, wrongAmount.signers, wrongAmount.signatures),
      ).to.be.revertedWithCustomError(escrow, 'InvalidSignature');
      await expect(escrow.release(id, 5n, ids.migration, forM1.deadline, forM1.signers, forM1.signatures))
        .to.be.revertedWithCustomError(registry, 'InvalidMilestone')
        .withArgs(id, 5n);

      // Same terms on another commitment: the commitment id is bound.
      const other = await registerMilestones([M0, M1], { offchainId: ids.commitment2 });
      await registry.connect(sponsor).activate(other);
      await escrow.connect(sponsor).deposit(other, TOTAL);
      await registry.connect(oracle).trigger(other, ids.event);
      const forFirst = await approvals(id, undefined, { amount: M0.amount });
      await expect(escrow.release(other, 0n, ids.migration, forFirst.deadline, forFirst.signers, forFirst.signatures)).to.be.revertedWithCustomError(
        escrow,
        'InvalidSignature',
      );
    });

    it('rejects approvals from non-approvers and expired approvals', async function () {
      const { approvals, escrow, stranger, recipient, id } = await loadFixture(twoMilestones);
      for (const outsider of [stranger, recipient]) {
        const s = await approvals(id, [outsider], { amount: M0.amount });
        await expect(escrow.release(id, 0n, ids.migration, s.deadline, s.signers, s.signatures))
          .to.be.revertedWithCustomError(escrow, 'NotAnApprover')
          .withArgs(id, outsider.address);
      }
      const now = BigInt(await time.latest());
      const late = await approvals(id, undefined, { amount: M0.amount, deadline: now + 60n });
      await time.increase(120);
      await expect(escrow.release(id, 0n, ids.migration, late.deadline, late.signers, late.signatures))
        .to.be.revertedWithCustomError(escrow, 'ApprovalExpired')
        .withArgs(late.deadline);
    });

    it('prevents duplicate release of a milestone and paying one migration twice', async function () {
      const { approvals, escrow, registry, token, recipient, id, registerMilestones, sponsor, oracle } = await loadFixture(twoMilestones);
      const s0 = await approvals(id, undefined, { amount: M0.amount });
      await escrow.release(id, 0n, ids.migration, s0.deadline, s0.signers, s0.signatures);
      await expect(escrow.release(id, 0n, ids.migration, s0.deadline, s0.signers, s0.signatures))
        .to.be.revertedWithCustomError(escrow, 'MilestoneNotOpen')
        .withArgs(id, 0n, MilestoneStatus.Released);
      // The same migration reference cannot pay milestone 1 …
      const again = await approvals(id, undefined, { milestoneIndex: 1n, amount: M1.amount });
      await expect(escrow.release(id, 1n, ids.migration, again.deadline, again.signers, again.signatures))
        .to.be.revertedWithCustomError(registry, 'ExecutionRefAlreadyUsed')
        .withArgs(ids.migration);
      // … nor another commitment.
      const other = await registerMilestones([M0, M1], { offchainId: ids.commitment2 });
      await registry.connect(sponsor).activate(other);
      await escrow.connect(sponsor).deposit(other, TOTAL);
      await registry.connect(oracle).trigger(other, ids.event);
      const cross = await approvals(other, undefined, { amount: M0.amount });
      await expect(escrow.release(other, 0n, ids.migration, cross.deadline, cross.signers, cross.signatures)).to.be.revertedWithCustomError(
        registry,
        'ExecutionRefAlreadyUsed',
      );
      expect(await token.balanceOf(recipient.address)).to.equal(M0.amount);
    });

    it('settles exactly one of two concurrent releases of the same milestone', async function () {
      const { approvals, escrow, token, recipient, relayer, stranger, id, expectInvariant } = await loadFixture(twoMilestones);
      const s0 = await approvals(id, undefined, { amount: M0.amount });
      await ethers.provider.send('evm_setAutomine', [false]);
      try {
        const opts = { gasLimit: 1_000_000n };
        const a = await escrow.connect(relayer).release(id, 0n, ids.migration, s0.deadline, s0.signers, s0.signatures, opts);
        const b = await escrow.connect(stranger).release(id, 0n, ids.migration, s0.deadline, s0.signers, s0.signatures, opts);
        await ethers.provider.send('evm_mine', []);
        const receipts = await Promise.all([a, b].map((tx) => ethers.provider.getTransactionReceipt(tx.hash)));
        expect(receipts.map((r) => r!.status).sort()).to.deep.equal([0, 1]);
        expect(receipts[0]!.blockNumber).to.equal(receipts[1]!.blockNumber);
      } finally {
        await ethers.provider.send('evm_setAutomine', [true]);
      }
      expect(await token.balanceOf(recipient.address)).to.equal(M0.amount);
      await expectInvariant(id);
    });
  });

  describe('expiry and refunds', function () {
    it('expires one milestone, refunds only its allocation, then executes on the other (the two-milestone scenario)', async function () {
      const { approvals, escrow, registry, token, sponsor, stranger, id, expectInvariant } = await loadFixture(twoMilestones);
      const [, m1] = await registry.milestonesOf(id);
      const s1 = await approvals(id, undefined, { milestoneIndex: 1n, migrationRef: ref2, amount: M1.amount, deadline: m1.expiresAt + 5n * DAY });

      // Not refundable while every milestone can still be released.
      await expect(escrow.connect(sponsor).refund(id))
        .to.be.revertedWithCustomError(escrow, 'NotRefundable')
        .withArgs(id, Status.Triggered);
      await expect(registry.connect(stranger).expireMilestone(id, 1n))
        .to.be.revertedWithCustomError(registry, 'SettlementWindowOpen')
        .withArgs(id, m1.expiresAt);

      await time.increaseTo(m1.expiresAt + 1n);
      await expect(escrow.release(id, 1n, ref2, s1.deadline, s1.signers, s1.signatures))
        .to.be.revertedWithCustomError(escrow, 'SettlementWindowClosed')
        .withArgs(id, m1.expiresAt);
      await expect(registry.connect(stranger).expireMilestone(id, 1n))
        .to.emit(registry, 'MilestoneExpired')
        .withArgs(id, 1n, stranger.address)
        .and.not.to.emit(registry, 'CommitmentExpired');
      expect(await registry.statusOf(id)).to.equal(Status.Triggered);

      const before = await token.balanceOf(sponsor.address);
      await expect(escrow.connect(sponsor).refund(id))
        .to.emit(escrow, 'MilestoneRefunded')
        .withArgs(id, 1n, M1.amount)
        .and.to.emit(escrow, 'FundsRefunded')
        .withArgs(id, sponsor.address, token.target, M1.amount, RefundReason.Expired);
      expect(await token.balanceOf(sponsor.address)).to.equal(before + M1.amount);
      expect(await escrow.milestoneAccountOf(id, 1n)).to.deep.equal([0n, M1.amount, 0n]);
      // Double refund: nothing left for the expired milestone; milestone 0's funds stay.
      await expect(escrow.connect(sponsor).refund(id)).to.be.revertedWithCustomError(escrow, 'NothingToRefund');
      expect(await escrow.heldBalance(id)).to.equal(M0.amount);

      const s0 = await approvals(id, undefined, { amount: M0.amount });
      await expect(escrow.release(id, 0n, ids.migration, s0.deadline, s0.signers, s0.signatures))
        .to.emit(registry, 'CommitmentExecuted')
        .withArgs(id, ids.migration, anyValue);
      const c = await registry.getCommitment(id);
      expect([c.status, c.releasedMilestones, c.settledMilestones]).to.deep.equal([BigInt(Status.Executed), 1n, 2n]);
      const acc = await expectInvariant(id);
      expect([acc.deposited, acc.released, acc.refunded, acc.held]).to.deep.equal([TOTAL, M0.amount, M1.amount, 0n]);
    });

    it('settles three milestones independently: release, expire + refund in the middle, release after the refund', async function () {
      const base = await loadFixture(deployNexora);
      const { registerMilestones, registry, escrow, token, sponsor, oracle, recipient, approvals, expectInvariant } = base;
      const A = { amount: USDC(300), settlementWindow: 30n * DAY, requiredApprovals: 1 };
      const B = { amount: USDC(200), settlementWindow: 10n * DAY, requiredApprovals: 1 };
      const C = { amount: USDC(500), settlementWindow: 20n * DAY, requiredApprovals: 1 };
      const refC = uuidToBytes32('7c3e9a1b-3333-4c5d-8e6f-000000000004');
      const id = await registerMilestones([A, B, C]);
      await registry.connect(sponsor).activate(id);
      await escrow.connect(sponsor).deposit(id, USDC(1000));
      await registry.connect(oracle).trigger(id, ids.event);
      const [, mB] = await registry.milestonesOf(id);

      // Milestone 0 is paid; the others are untouched.
      const sA = await approvals(id, undefined, { milestoneIndex: 0n, amount: A.amount });
      await escrow.release(id, 0n, ids.migration, sA.deadline, sA.signers, sA.signatures);
      expect(await escrow.heldBalance(id)).to.equal(USDC(700));

      // Milestone 1 lapses; refund() expires it and returns only its 200.
      await time.increaseTo(mB.expiresAt + 1n);
      const before = await token.balanceOf(sponsor.address);
      await expect(escrow.connect(sponsor).refund(id))
        // The escrow expires it in the registry on the sponsor's behalf.
        .to.emit(registry, 'MilestoneExpired')
        .withArgs(id, 1n, escrow.target)
        .and.to.emit(escrow, 'MilestoneRefunded')
        .withArgs(id, 1n, B.amount);
      expect(await token.balanceOf(sponsor.address)).to.equal(before + B.amount);
      expect(await escrow.heldBalance(id)).to.equal(C.amount);
      await expect(escrow.connect(sponsor).refund(id)).to.be.revertedWithCustomError(escrow, 'NothingToRefund');

      // Milestone 2 is still open and fully covered: it pays after the refund.
      const recipientBefore = await token.balanceOf(recipient.address);
      const sC = await approvals(id, undefined, { milestoneIndex: 2n, migrationRef: refC, amount: C.amount });
      await expect(escrow.release(id, 2n, refC, sC.deadline, sC.signers, sC.signatures))
        .to.emit(registry, 'CommitmentExecuted')
        .withArgs(id, refC, anyValue);
      expect(await token.balanceOf(recipient.address)).to.equal(recipientBefore + C.amount);

      const ms = await registry.milestonesOf(id);
      expect(ms.map((m) => m.status)).to.deep.equal([
        BigInt(MilestoneStatus.Released),
        BigInt(MilestoneStatus.Expired),
        BigInt(MilestoneStatus.Released),
      ]);
      expect(await escrow.milestoneAccountOf(id, 0n)).to.deep.equal([A.amount, 0n, 0n]);
      expect(await escrow.milestoneAccountOf(id, 1n)).to.deep.equal([0n, B.amount, 0n]);
      expect(await escrow.milestoneAccountOf(id, 2n)).to.deep.equal([C.amount, 0n, 0n]);
      const acc = await expectInvariant(id);
      expect([acc.deposited, acc.released, acc.refunded, acc.held]).to.deep.equal([USDC(1000), USDC(800), USDC(200), 0n]);
    });

    it('never refunds funds still needed by an open milestone', async function () {
      const { escrow, registry, sponsor, id, expectInvariant } = await loadFixture(partlyFunded700);
      const [, m1] = await registry.milestonesOf(id);
      await time.increaseTo(m1.expiresAt + 1n);
      // 700 held, 600 reserved for milestone 0: only 100 of milestone 1's 400 is refundable now.
      await expect(escrow.connect(sponsor).refund(id))
        .to.emit(registry, 'MilestoneExpired')
        .and.to.emit(escrow, 'MilestoneRefunded')
        .withArgs(id, 1n, USDC(100));
      expect(await escrow.heldBalance(id)).to.equal(M0.amount);
      expect((await escrow.milestoneAccountOf(id, 1n)).refundable).to.equal(USDC(300));
      await expectInvariant(id);
    });

    it('expires the commitment when every milestone expires unpaid, and refunds everything once', async function () {
      const { escrow, registry, token, sponsor, stranger, id, expectInvariant } = await loadFixture(twoMilestones);
      const c = await registry.getCommitment(id);
      await expect(registry.connect(stranger).expire(id))
        .to.be.revertedWithCustomError(registry, 'SettlementWindowOpen')
        .withArgs(id, c.expiresAt);
      await time.increaseTo(c.expiresAt + 1n);
      await expect(registry.connect(stranger).expire(id))
        .to.emit(registry, 'MilestoneExpired')
        .and.to.emit(registry, 'CommitmentExpired')
        .withArgs(id, stranger.address);
      const before = await token.balanceOf(sponsor.address);
      await expect(escrow.connect(sponsor).refund(id))
        .to.emit(escrow, 'FundsRefunded')
        .withArgs(id, sponsor.address, token.target, TOTAL, RefundReason.Expired);
      expect(await token.balanceOf(sponsor.address)).to.equal(before + TOTAL);
      await expect(escrow.connect(sponsor).refund(id)).to.be.revertedWithCustomError(escrow, 'NothingToRefund');
      await expectInvariant(id);
    });

    it('refunds everything held after cancellation, before any milestone opens', async function () {
      const { registerMilestones, escrow, registry, sponsor, stranger, token, expectInvariant } = await loadFixture(deployNexora);
      const id = await registerMilestones([M0, M1]);
      await escrow.connect(sponsor).deposit(id, USDC(250));
      await registry.connect(sponsor).cancel(id);
      await expect(escrow.connect(stranger).refund(id)).to.be.revertedWithCustomError(escrow, 'NotCommitmentOwner');
      await expect(escrow.connect(sponsor).refund(id))
        .to.emit(escrow, 'FundsRefunded')
        .withArgs(id, sponsor.address, token.target, USDC(250), RefundReason.Cancelled);
      await expect(escrow.connect(sponsor).refund(id)).to.be.revertedWithCustomError(escrow, 'NothingToRefund');
      await expectInvariant(id);
    });
  });

  describe('chain reaction by parent milestone', function () {
    it('triggers a child on its parent milestone, and a full-execution child only when every milestone is released', async function () {
      const { approvals, escrow, registry, registerMilestones, relayer, sponsor, id } = await loadFixture(twoMilestones);
      const childOverrides = {
        parentId: id,
        upstreamProjectId: ids.downstreamProject,
        downstreamProjectId: ids.thirdProject,
      };
      const onFirst = await registerMilestones([M0], { ...childOverrides, offchainId: ids.child }, 1n);
      const onAll = await registerMilestones([M0], { ...childOverrides, offchainId: ids.commitment2 }, 0n);
      await expect(registerMilestones([M0], { ...childOverrides, offchainId: ref2 }, 3n))
        .to.be.revertedWithCustomError(registry, 'InvalidParameter')
        .withArgs('parentMilestone');
      await registry.connect(sponsor).activate(onFirst);
      await registry.connect(sponsor).activate(onAll);

      await expect(registry.connect(relayer).triggerByParent(onFirst))
        .to.be.revertedWithCustomError(registry, 'ParentMilestoneNotReleased')
        .withArgs(id, 0n);
      const s0 = await approvals(id, undefined, { amount: M0.amount });
      await escrow.release(id, 0n, ids.migration, s0.deadline, s0.signers, s0.signatures);
      await expect(registry.connect(relayer).triggerByParent(onFirst))
        .to.emit(registry, 'CommitmentTriggered')
        .withArgs(onFirst, ids.migration, TriggerSource.ParentExecuted, relayer.address, anyValue);
      await expect(registry.connect(relayer).triggerByParent(onAll))
        .to.be.revertedWithCustomError(registry, 'ParentNotExecuted')
        .withArgs(id);

      // Milestone 1 expires: the parent ends Executed, but not fully released.
      const [, m1] = await registry.milestonesOf(id);
      await time.increaseTo(m1.expiresAt + 1n);
      await registry.expireMilestone(id, 1n);
      expect(await registry.statusOf(id)).to.equal(Status.Executed);
      await expect(registry.connect(relayer).triggerByParent(onAll)).to.be.revertedWithCustomError(registry, 'ParentNotExecuted');
    });
  });

  describe('token transfer safety', function () {
    it('blocks re-entering another milestone release during a release transfer', async function () {
      const base = await loadFixture(deployNexora);
      const { registerMilestones, escrow, registry, sponsor, oracle, admin, approvals } = base;
      const evil = await ethers.deployContract('ReentrantERC20', [], admin);
      await evil.transfer(sponsor.address, TOTAL);
      await evil.connect(sponsor).approve(escrow.target, ethers.MaxUint256);
      const id = await registerMilestones([M0, M1], { token: evil.target });
      await registry.connect(sponsor).activate(id);
      await escrow.connect(sponsor).deposit(id, TOTAL);
      await registry.connect(oracle).trigger(id, ids.event);
      const s0 = await approvals(id, undefined, { token: evil.target as string, amount: M0.amount });
      const s1 = await approvals(id, undefined, { token: evil.target as string, milestoneIndex: 1n, migrationRef: ref2, amount: M1.amount });
      await evil.arm(escrow.target, escrow.interface.encodeFunctionData('release', [id, 1n, ref2, s1.deadline, s1.signers, s1.signatures]));
      await expect(escrow.release(id, 0n, ids.migration, s0.deadline, s0.signers, s0.signatures)).to.be.revertedWithCustomError(
        escrow,
        'ReentrancyGuardReentrantCall',
      );
      const ms = await registry.milestonesOf(id);
      expect(ms.map((m) => m.status)).to.deep.equal([BigInt(MilestoneStatus.Open), BigInt(MilestoneStatus.Open)]);
    });

    it('reverts the whole release when the token transfer fails, leaving the milestone open', async function () {
      const base = await loadFixture(deployNexora);
      const { registerMilestones, escrow, registry, sponsor, oracle, admin, approvals, expectInvariant } = base;
      const failing = await ethers.deployContract('FailingERC20', [], admin);
      await failing.transfer(sponsor.address, TOTAL);
      await failing.connect(sponsor).approve(escrow.target, ethers.MaxUint256);
      const id = await registerMilestones([M0, M1], { token: failing.target });
      await registry.connect(sponsor).activate(id);
      await escrow.connect(sponsor).deposit(id, TOTAL);
      await registry.connect(oracle).trigger(id, ids.event);
      await failing.setFailTransfers(true);
      const s0 = await approvals(id, undefined, { token: failing.target as string, amount: M0.amount });
      await expect(escrow.release(id, 0n, ids.migration, s0.deadline, s0.signers, s0.signatures))
        .to.be.revertedWithCustomError(escrow, 'SafeERC20FailedOperation')
        .withArgs(failing.target);
      expect((await registry.getMilestone(id, 0n)).status).to.equal(BigInt(MilestoneStatus.Open));
      expect(await registry.executionRefUsed(ids.migration)).to.equal(false);
      expect((await escrow.accountOf(id)).released).to.equal(0n);
      await failing.setFailTransfers(false);
      await escrow.release(id, 0n, ids.migration, s0.deadline, s0.signers, s0.signatures);
      await expectInvariant(id);
    });
  });
});
