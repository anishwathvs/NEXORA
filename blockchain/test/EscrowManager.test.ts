import { expect } from 'chai';
import { anyValue } from '@nomicfoundation/hardhat-ethers-chai-matchers/withArgs';
import { AMOUNT, DAY, deployNexora, ethers, networkHelpers, RefundReason, Status, TriggerSource, USDC } from './fixture.js';
import { ids, signRelease, sortBySigner } from './helpers.js';

const { loadFixture, time } = networkHelpers;

describe('EscrowManager', function () {
  describe('deposits', function () {
    it('accepts the owner’s ERC-20 deposit and reports full funding', async function () {
      const { register, escrow, token, sponsor } = await loadFixture(deployNexora);
      const id = await register();
      const before = await token.balanceOf(sponsor.address);

      await expect(escrow.connect(sponsor).deposit(id, AMOUNT))
        .to.emit(escrow, 'Deposited')
        .withArgs(id, sponsor.address, token.target, AMOUNT, AMOUNT, AMOUNT)
        .and.to.emit(escrow, 'EscrowFunded')
        .withArgs(id, token.target, AMOUNT);

      expect(await token.balanceOf(sponsor.address)).to.equal(before - AMOUNT);
      expect(await token.balanceOf(escrow.target)).to.equal(AMOUNT);
      expect(await escrow.heldBalance(id)).to.equal(AMOUNT);
      expect(await escrow.isFullyFunded(id)).to.equal(true);
      const account = await escrow.accountOf(id);
      expect([account.deposited, account.released, account.refunded]).to.deep.equal([AMOUNT, 0n, 0n]);
    });

    it('tracks partial deposits and signals funding only when complete', async function () {
      const { register, escrow, sponsor } = await loadFixture(deployNexora);
      const id = await register();
      await expect(escrow.connect(sponsor).deposit(id, USDC(500))).to.not.emit(escrow, 'EscrowFunded');
      expect(await escrow.isFullyFunded(id)).to.equal(false);
      await expect(escrow.connect(sponsor).deposit(id, USDC(1000)))
        .to.emit(escrow, 'Deposited')
        .withArgs(id, anyValue, anyValue, USDC(1000), AMOUNT, AMOUNT)
        .and.to.emit(escrow, 'EscrowFunded');
    });

    it('rejects deposits beyond the committed amount and zero deposits', async function () {
      const { register, escrow, sponsor } = await loadFixture(deployNexora);
      const id = await register();
      await escrow.connect(sponsor).deposit(id, USDC(1000));
      await expect(escrow.connect(sponsor).deposit(id, USDC(501)))
        .to.be.revertedWithCustomError(escrow, 'ExceedsCommitment')
        .withArgs(id, USDC(501), USDC(500));
      await expect(escrow.connect(sponsor).deposit(id, 0n)).to.be.revertedWithCustomError(escrow, 'ZeroAmount');
    });

    it('fails on insufficient token balance or allowance without changing accounting', async function () {
      const { register, escrow, token, sponsor, admin } = await loadFixture(deployNexora);
      const id = await register({ amount: USDC(500_000) });
      await expect(escrow.connect(sponsor).deposit(id, USDC(200_000))).to.be.revertedWithCustomError(
        token,
        'ERC20InsufficientBalance',
      );
      await token.connect(sponsor).approve(escrow.target, USDC(10));
      await expect(escrow.connect(sponsor).deposit(id, USDC(11))).to.be.revertedWithCustomError(
        token,
        'ERC20InsufficientAllowance',
      );
      expect((await escrow.accountOf(id)).deposited).to.equal(0n);
      expect(await token.balanceOf(escrow.target)).to.equal(0n);
      void admin;
    });

    it('rejects deposits from anyone but the commitment owner', async function () {
      const { register, escrow, token, admin, stranger } = await loadFixture(deployNexora);
      const id = await register();
      await token.connect(admin).transfer(stranger.address, AMOUNT);
      await token.connect(stranger).approve(escrow.target, AMOUNT);
      await expect(escrow.connect(stranger).deposit(id, AMOUNT))
        .to.be.revertedWithCustomError(escrow, 'NotCommitmentOwner')
        .withArgs(id, stranger.address);
    });

    it('rejects deposits to unknown, cancelled or expired commitments', async function () {
      const { register, triggeredAndFunded, escrow, registry, sponsor } = await loadFixture(deployNexora);
      await expect(escrow.connect(sponsor).deposit(42n, 1n)).to.be.revertedWithCustomError(registry, 'UnknownCommitment');

      const cancelled = await register({ offchainId: ids.commitment2 });
      await registry.connect(sponsor).cancel(cancelled);
      await expect(escrow.connect(sponsor).deposit(cancelled, 1n))
        .to.be.revertedWithCustomError(escrow, 'CommitmentNotOpen')
        .withArgs(cancelled, Status.Cancelled);

      const triggered = await triggeredAndFunded({ amount: USDC(100) });
      // Top-ups are allowed inside the window but the commitment is already full;
      // after the window the commitment is closed for deposits.
      await time.increase(31n * DAY);
      await expect(escrow.connect(sponsor).deposit(triggered, 1n))
        .to.be.revertedWithCustomError(escrow, 'CommitmentNotOpen')
        .withArgs(triggered, Status.Triggered);
    });

    it('rejects tokens that deliver less than the deposited amount', async function () {
      const { register, escrow, sponsor } = await loadFixture(deployNexora);
      const fee = await ethers.deployContract('FeeOnTransferERC20', [], sponsor);
      await fee.approve(escrow.target, ethers.MaxUint256);
      const id = await register({ token: fee.target, amount: 1000n });
      await expect(escrow.connect(sponsor).deposit(id, 1000n))
        .to.be.revertedWithCustomError(escrow, 'TransferAmountMismatch')
        .withArgs(1000n, 990n);
      expect((await escrow.accountOf(id)).deposited).to.equal(0n);
    });
  });

  describe('release with maintainer approvals', function () {
    it('pays the recipient once a quorum of approvers has signed', async function () {
      const { triggeredAndFunded, approvals, escrow, registry, token, recipient, relayer } = await loadFixture(deployNexora);
      const id = await triggeredAndFunded();
      const { deadline, signers, signatures } = await approvals(id);

      // Any relayer may submit; the destination is fixed by the commitment.
      await expect(escrow.connect(relayer).release(id, 0n, ids.migration, deadline, signers, signatures))
        .to.emit(escrow, 'FundsReleased')
        .withArgs(id, ids.migration, recipient.address, 0n, token.target, AMOUNT, signers)
        .and.to.emit(registry, 'CommitmentExecuted')
        .withArgs(id, ids.migration, anyValue);

      expect(await token.balanceOf(recipient.address)).to.equal(AMOUNT);
      expect(await token.balanceOf(escrow.target)).to.equal(0n);
      expect(await escrow.heldBalance(id)).to.equal(0n);
      expect((await escrow.accountOf(id)).released).to.equal(AMOUNT);
      const c = await registry.getCommitment(id);
      expect(c.status).to.equal(Status.Executed);
      expect(c.executionRef).to.equal(ids.migration);
    });

    it('accepts approvals from contract wallets (ERC-1271)', async function () {
      const { triggeredAndFunded, escrow, chainId, approverA, approverB, recipient, token, sponsor, registry } =
        await loadFixture(deployNexora);
      const wallet = await ethers.deployContract('ERC1271Wallet', [approverB.address]);
      const id = await triggeredAndFunded({ approvers: [approverA.address, wallet.target], requiredApprovals: 2 });
      const deadline = BigInt(await time.latest()) + DAY;
      const approval = { commitmentId: id, milestoneIndex: 0n, migrationRef: ids.migration, recipient: recipient.address, token: token.target as string, amount: AMOUNT, deadline };
      const { signers, signatures } = sortBySigner([
        { signer: approverA.address, signature: await signRelease(approverA, escrow, chainId, approval) },
        // The wallet's owner key signs on the wallet's behalf.
        { signer: wallet.target as string, signature: await signRelease(approverB, escrow, chainId, approval) },
      ]);
      await expect(escrow.connect(sponsor).release(id, 0n, ids.migration, deadline, signers, signatures)).to.emit(escrow, 'FundsReleased');
      expect(await registry.statusOf(id)).to.equal(Status.Executed);
    });

    it('prevents duplicate payment', async function () {
      const { triggeredAndFunded, approvals, escrow, sponsor, token, recipient } = await loadFixture(deployNexora);
      const id = await triggeredAndFunded();
      const { deadline, signers, signatures } = await approvals(id);
      await escrow.release(id, 0n, ids.migration, deadline, signers, signatures);

      await expect(escrow.release(id, 0n, ids.migration, deadline, signers, signatures))
        .to.be.revertedWithCustomError(escrow, 'NotTriggered')
        .withArgs(id, Status.Executed);
      const other = await approvals(id, undefined, { migrationRef: ids.otherMigration });
      await expect(escrow.release(id, 0n, ids.otherMigration, other.deadline, other.signers, other.signatures)).to.be.revertedWithCustomError(
        escrow,
        'NotTriggered',
      );
      await expect(escrow.connect(sponsor).refund(id))
        .to.be.revertedWithCustomError(escrow, 'NotRefundable')
        .withArgs(id, Status.Executed);
      expect(await token.balanceOf(recipient.address)).to.equal(AMOUNT);
    });

    describe('invalid approvals', function () {
      it('rejects too few approvals', async function () {
        const { triggeredAndFunded, approvals, escrow, approverA } = await loadFixture(deployNexora);
        const id = await triggeredAndFunded();
        const { deadline, signers, signatures } = await approvals(id, [approverA]);
        await expect(escrow.release(id, 0n, ids.migration, deadline, signers, signatures))
          .to.be.revertedWithCustomError(escrow, 'InsufficientApprovals')
          .withArgs(1n, 2n);
      });

      it('rejects signatures from accounts that are not approvers (including the recipient and owner)', async function () {
        const { triggeredAndFunded, approvals, escrow, approverA, stranger, recipient, sponsor } = await loadFixture(deployNexora);
        const id = await triggeredAndFunded();
        for (const outsider of [stranger, recipient, sponsor]) {
          const { deadline, signers, signatures } = await approvals(id, [approverA, outsider]);
          await expect(escrow.release(id, 0n, ids.migration, deadline, signers, signatures))
            .to.be.revertedWithCustomError(escrow, 'NotAnApprover')
            .withArgs(id, outsider.address);
        }
      });

      it('rejects a signer counted twice or out of order', async function () {
        const { triggeredAndFunded, approvals, escrow, approverA, approverB } = await loadFixture(deployNexora);
        const id = await triggeredAndFunded();
        const { deadline, signers, signatures } = await approvals(id, [approverA, approverB]);
        await expect(escrow.release(id, 0n, ids.migration, deadline, [signers[0], signers[0]], [signatures[0], signatures[0]]))
          .to.be.revertedWithCustomError(escrow, 'SignersNotSorted')
          .withArgs(signers[0]);
        await expect(
          escrow.release(id, 0n, ids.migration, deadline, [...signers].reverse(), [...signatures].reverse()),
        ).to.be.revertedWithCustomError(escrow, 'SignersNotSorted');
        await expect(escrow.release(id, 0n, ids.migration, deadline, signers, [signatures[0]]))
          .to.be.revertedWithCustomError(escrow, 'ApprovalCountMismatch')
          .withArgs(2n, 1n);
      });

      it('rejects signatures over different terms', async function () {
        const { triggeredAndFunded, approvals, escrow, stranger, approverA, approverB } = await loadFixture(deployNexora);
        const id = await triggeredAndFunded();
        const variants = [
          { migrationRef: ids.otherMigration }, // approved a different migration
          { recipient: stranger.address }, // signed a different payee
          { amount: AMOUNT + 1n }, // signed a different amount
          { token: stranger.address }, // signed a different token
        ];
        for (const v of variants) {
          const { deadline, signers, signatures } = await approvals(id, [approverA, approverB], v);
          await expect(escrow.release(id, 0n, ids.migration, deadline, signers, signatures)).to.be.revertedWithCustomError(
            escrow,
            'InvalidSignature',
          );
        }
        // Signatures are bound to their deadline.
        const signed = await approvals(id);
        await expect(escrow.release(id, 0n, ids.migration, signed.deadline + 1n, signed.signers, signed.signatures)).to.be.revertedWithCustomError(
          escrow,
          'InvalidSignature',
        );
        // Garbage bytes.
        await expect(
          escrow.release(id, 0n, ids.migration, signed.deadline, signed.signers, [signed.signatures[0], '0x1234']),
        ).to.be.revertedWithCustomError(escrow, 'InvalidSignature');
      });

      it('rejects approvals replayed from another commitment or another escrow deployment', async function () {
        const { triggeredAndFunded, approvals, escrow, registry, admin } = await loadFixture(deployNexora);
        const first = await triggeredAndFunded();
        const second = await triggeredAndFunded({ offchainId: ids.commitment2 });
        const forFirst = await approvals(first);
        await expect(escrow.release(second, 0n, ids.migration, forFirst.deadline, forFirst.signers, forFirst.signatures)).to.be.revertedWithCustomError(
          escrow,
          'InvalidSignature',
        );
        const otherEscrow = await ethers.deployContract('EscrowManager', [admin.address, registry.target]);
        const forOther = await approvals(first, undefined, { escrowAddress: otherEscrow });
        await expect(escrow.release(first, 0n, ids.migration, forOther.deadline, forOther.signers, forOther.signatures)).to.be.revertedWithCustomError(
          escrow,
          'InvalidSignature',
        );
      });

      it('rejects expired approvals and an empty migration reference', async function () {
        const { triggeredAndFunded, approvals, escrow } = await loadFixture(deployNexora);
        const id = await triggeredAndFunded();
        const now = BigInt(await time.latest());
        const { signers, signatures } = await approvals(id, undefined, { deadline: now + 60n });
        await time.increase(61n);
        await expect(escrow.release(id, 0n, ids.migration, now + 60n, signers, signatures))
          .to.be.revertedWithCustomError(escrow, 'ApprovalExpired')
          .withArgs(now + 60n);
        const fresh = await approvals(id, undefined, { migrationRef: ethers.ZeroHash });
        await expect(escrow.release(id, 0n, ethers.ZeroHash, fresh.deadline, fresh.signers, fresh.signatures)).to.be.revertedWithCustomError(
          escrow,
          'InvalidMigrationRef',
        );
      });
    });

    it('does not release before the trigger or before full funding', async function () {
      const { register, approvals, escrow, registry, sponsor, oracle } = await loadFixture(deployNexora);
      const id = await register();
      await registry.connect(sponsor).activate(id);
      await escrow.connect(sponsor).deposit(id, USDC(1000));
      const signed = await approvals(id);
      await expect(escrow.release(id, 0n, ids.migration, signed.deadline, signed.signers, signed.signatures))
        .to.be.revertedWithCustomError(escrow, 'NotTriggered')
        .withArgs(id, Status.Active);
      await registry.connect(oracle).trigger(id, ids.event);
      await expect(escrow.release(id, 0n, ids.migration, signed.deadline, signed.signers, signed.signatures))
        .to.be.revertedWithCustomError(escrow, 'InsufficientEscrow')
        .withArgs(id, USDC(1000), AMOUNT);
      await escrow.connect(sponsor).deposit(id, USDC(500));
      await expect(escrow.release(id, 0n, ids.migration, signed.deadline, signed.signers, signed.signatures)).to.emit(
        escrow,
        'FundsReleased',
      );
    });
  });

  describe('expiry and refunds', function () {
    it('refunds a cancelled commitment to its owner, once', async function () {
      const { register, escrow, registry, token, sponsor } = await loadFixture(deployNexora);
      const id = await register();
      await escrow.connect(sponsor).deposit(id, USDC(400));
      const before = await token.balanceOf(sponsor.address);
      await registry.connect(sponsor).cancel(id);

      await expect(escrow.connect(sponsor).refund(id))
        .to.emit(escrow, 'FundsRefunded')
        .withArgs(id, sponsor.address, token.target, USDC(400), RefundReason.Cancelled);
      expect(await token.balanceOf(sponsor.address)).to.equal(before + USDC(400));
      expect((await escrow.accountOf(id)).refunded).to.equal(USDC(400));
      await expect(escrow.connect(sponsor).refund(id)).to.be.revertedWithCustomError(escrow, 'NothingToRefund').withArgs(id);
    });

    it('refunds after the settlement window elapses and then refuses release', async function () {
      const { triggeredAndFunded, approvals, escrow, registry, token, sponsor } = await loadFixture(deployNexora);
      const id = await triggeredAndFunded();
      const signed = await approvals(id, undefined, { deadline: BigInt(await time.latest()) + 60n * DAY });

      await expect(escrow.connect(sponsor).refund(id))
        .to.be.revertedWithCustomError(escrow, 'NotRefundable')
        .withArgs(id, Status.Triggered);

      const { expiresAt } = await registry.getCommitment(id);
      await time.increaseTo(expiresAt + 1n);
      await expect(escrow.release(id, 0n, ids.migration, signed.deadline, signed.signers, signed.signatures))
        .to.be.revertedWithCustomError(escrow, 'SettlementWindowClosed')
        .withArgs(id, expiresAt);

      const before = await token.balanceOf(sponsor.address);
      await expect(escrow.connect(sponsor).refund(id))
        .to.emit(registry, 'CommitmentExpired')
        .withArgs(id, escrow.target)
        .and.to.emit(escrow, 'FundsRefunded')
        .withArgs(id, sponsor.address, token.target, AMOUNT, RefundReason.Expired);
      expect(await token.balanceOf(sponsor.address)).to.equal(before + AMOUNT);
      expect(await registry.statusOf(id)).to.equal(Status.Expired);
      await expect(escrow.release(id, 0n, ids.migration, signed.deadline, signed.signers, signed.signatures)).to.be.revertedWithCustomError(
        escrow,
        'NotTriggered',
      );
    });

    it('refunds a commitment someone else already expired', async function () {
      const { triggeredAndFunded, escrow, registry, sponsor, stranger } = await loadFixture(deployNexora);
      const id = await triggeredAndFunded();
      await time.increase(31n * DAY);
      await registry.connect(stranger).expire(id);
      await expect(escrow.connect(sponsor).refund(id))
        .to.emit(escrow, 'FundsRefunded')
        .withArgs(id, sponsor.address, anyValue, AMOUNT, RefundReason.Expired);
    });

    it('refuses refunds to non-owners and for open commitments', async function () {
      const { register, triggeredAndFunded, escrow, registry, sponsor, stranger } = await loadFixture(deployNexora);
      const active = await register({ offchainId: ids.commitment2 });
      await registry.connect(sponsor).activate(active);
      await escrow.connect(sponsor).deposit(active, USDC(1));
      await expect(escrow.connect(sponsor).refund(active))
        .to.be.revertedWithCustomError(escrow, 'NotRefundable')
        .withArgs(active, Status.Active);

      const id = await triggeredAndFunded();
      await time.increase(31n * DAY);
      await expect(escrow.connect(stranger).refund(id))
        .to.be.revertedWithCustomError(escrow, 'NotCommitmentOwner')
        .withArgs(id, stranger.address);
    });

    it('reports nothing to refund for an unfunded cancelled commitment', async function () {
      const { register, escrow, registry, sponsor } = await loadFixture(deployNexora);
      const id = await register();
      await registry.connect(sponsor).cancel(id);
      await expect(escrow.connect(sponsor).refund(id)).to.be.revertedWithCustomError(escrow, 'NothingToRefund');
    });
  });

  describe('reentrancy protection', function () {
    async function reentrantSetup() {
      const base = await deployNexora();
      const { escrow, sponsor, admin } = base;
      const evil = await ethers.deployContract('ReentrantERC20', [], admin);
      await evil.transfer(sponsor.address, AMOUNT * 10n);
      await evil.connect(sponsor).approve(escrow.target, ethers.MaxUint256);
      return { ...base, evil };
    }

    it('blocks re-entering refund during a refund transfer', async function () {
      const { register, escrow, registry, sponsor, evil } = await loadFixture(reentrantSetup);
      const id = await register({ token: evil.target });
      await escrow.connect(sponsor).deposit(id, AMOUNT);
      await registry.connect(sponsor).cancel(id);
      await evil.arm(escrow.target, escrow.interface.encodeFunctionData('refund', [id]));
      await expect(escrow.connect(sponsor).refund(id)).to.be.revertedWithCustomError(escrow, 'ReentrancyGuardReentrantCall');
      expect(await escrow.heldBalance(id)).to.equal(AMOUNT);
    });

    it('blocks re-entering release during a release transfer', async function () {
      const { register, approvals, escrow, registry, sponsor, oracle, evil } = await loadFixture(reentrantSetup);
      const id = await register({ token: evil.target });
      await registry.connect(sponsor).activate(id);
      await escrow.connect(sponsor).deposit(id, AMOUNT);
      await registry.connect(oracle).trigger(id, ids.event);
      const { deadline, signers, signatures } = await approvals(id, undefined, { token: evil.target as string });
      await evil.arm(
        escrow.target,
        escrow.interface.encodeFunctionData('release', [id, 0n, ids.migration, deadline, signers, signatures]),
      );
      await expect(escrow.release(id, 0n, ids.migration, deadline, signers, signatures)).to.be.revertedWithCustomError(
        escrow,
        'ReentrancyGuardReentrantCall',
      );
      expect(await registry.statusOf(id)).to.equal(Status.Triggered);
    });

    it('blocks re-entering deposit during a deposit transfer', async function () {
      const { register, escrow, sponsor, evil } = await loadFixture(reentrantSetup);
      const id = await register({ token: evil.target });
      await evil.arm(escrow.target, escrow.interface.encodeFunctionData('deposit', [id, 1n]));
      await expect(escrow.connect(sponsor).deposit(id, USDC(1))).to.be.revertedWithCustomError(
        escrow,
        'ReentrancyGuardReentrantCall',
      );
    });
  });

  describe('pause', function () {
    it('blocks deposits, releases and refunds while paused', async function () {
      const { register, triggeredAndFunded, approvals, escrow, registry, admin, sponsor, stranger } = await loadFixture(deployNexora);
      const id = await triggeredAndFunded();
      const cancelled = await register({ offchainId: ids.commitment2 });
      await escrow.connect(sponsor).deposit(cancelled, USDC(1));
      await registry.connect(sponsor).cancel(cancelled);
      const signed = await approvals(id);

      await expect(escrow.connect(stranger).pause()).to.be.revertedWithCustomError(escrow, 'AccessControlUnauthorizedAccount');
      await escrow.connect(admin).pause();
      await expect(escrow.connect(sponsor).deposit(cancelled, 1n)).to.be.revertedWithCustomError(escrow, 'EnforcedPause');
      await expect(escrow.release(id, 0n, ids.migration, signed.deadline, signed.signers, signed.signatures)).to.be.revertedWithCustomError(
        escrow,
        'EnforcedPause',
      );
      await expect(escrow.connect(sponsor).refund(cancelled)).to.be.revertedWithCustomError(escrow, 'EnforcedPause');

      await escrow.connect(admin).unpause();
      await expect(escrow.release(id, 0n, ids.migration, signed.deadline, signed.signers, signed.signatures)).to.emit(escrow, 'FundsReleased');
      await expect(escrow.connect(sponsor).refund(cancelled)).to.emit(escrow, 'FundsRefunded');
    });

    it('stops releases when the registry is paused', async function () {
      const { triggeredAndFunded, approvals, escrow, registry, admin } = await loadFixture(deployNexora);
      const id = await triggeredAndFunded();
      const signed = await approvals(id);
      await registry.connect(admin).pause();
      await expect(escrow.release(id, 0n, ids.migration, signed.deadline, signed.signers, signed.signatures)).to.be.revertedWithCustomError(
        registry,
        'EnforcedPause',
      );
    });
  });

  describe('multiple commitments', function () {
    it('keeps balances isolated per commitment', async function () {
      const { register, triggeredAndFunded, approvals, escrow, registry, token, sponsor, recipient } = await loadFixture(deployNexora);
      const a = await triggeredAndFunded();
      const b = await register({ offchainId: ids.commitment2, amount: USDC(700) });
      await escrow.connect(sponsor).deposit(b, USDC(300));
      expect(await token.balanceOf(escrow.target)).to.equal(AMOUNT + USDC(300));

      const signed = await approvals(a);
      await escrow.release(a, 0n, ids.migration, signed.deadline, signed.signers, signed.signatures);
      expect(await escrow.heldBalance(b)).to.equal(USDC(300));
      expect(await token.balanceOf(escrow.target)).to.equal(USDC(300));
      expect(await token.balanceOf(recipient.address)).to.equal(AMOUNT);

      // Approvals for A cannot pay out B.
      await registry.connect(sponsor).activate(b);
      await escrow.connect(sponsor).deposit(b, USDC(400));
      await registry.connect(sponsor).trigger(b, ids.event);
      await expect(escrow.release(b, 0n, ids.migration, signed.deadline, signed.signers, signed.signatures)).to.be.revertedWithCustomError(
        escrow,
        'InvalidSignature',
      );

      await time.increase(31n * DAY);
      await expect(escrow.connect(sponsor).refund(b))
        .to.emit(escrow, 'FundsRefunded')
        .withArgs(b, sponsor.address, token.target, USDC(700), RefundReason.Expired);
      expect(await token.balanceOf(escrow.target)).to.equal(0n);
    });
  });

  describe('chain reaction', function () {
    it('lets anyone trigger a child commitment once its parent was executed on-chain', async function () {
      const { triggeredAndFunded, register, approvals, escrow, registry, sponsor, stranger } = await loadFixture(deployNexora);
      const parent = await triggeredAndFunded();
      const child = await register({
        offchainId: ids.child,
        parentId: parent,
        upstreamProjectId: ids.downstreamProject,
        downstreamProjectId: ids.thirdProject,
      });
      await registry.connect(sponsor).activate(child);

      await expect(registry.connect(stranger).triggerByParent(child))
        .to.be.revertedWithCustomError(registry, 'ParentNotExecuted')
        .withArgs(parent);

      const signed = await approvals(parent);
      await escrow.release(parent, 0n, ids.migration, signed.deadline, signed.signers, signed.signatures);

      await expect(registry.connect(stranger).triggerByParent(child))
        .to.emit(registry, 'CommitmentTriggered')
        .withArgs(child, ids.migration, TriggerSource.ParentExecuted, stranger.address, anyValue);
      expect((await registry.getCommitment(child)).triggerRef).to.equal(ids.migration);
      await expect(registry.connect(stranger).triggerByParent(child)).to.be.revertedWithCustomError(registry, 'InvalidStatus');
    });

    it('refuses chain triggering for commitments without a parent', async function () {
      const { register, registry, sponsor, stranger } = await loadFixture(deployNexora);
      const id = await register();
      await registry.connect(sponsor).activate(id);
      await expect(registry.connect(stranger).triggerByParent(id)).to.be.revertedWithCustomError(registry, 'InvalidParent').withArgs(0n);
    });
  });

  describe('EIP-712 domain', function () {
    it('exposes the digest approvers sign', async function () {
      const { escrow, chainId, recipient, token } = await loadFixture(deployNexora);
      const approval = { commitmentId: 1n, milestoneIndex: 3n, migrationRef: ids.migration, recipient: recipient.address, token: token.target as string, amount: AMOUNT, deadline: 123n };
      const expected = ethers.TypedDataEncoder.hash(
        { name: 'NEXORA Escrow', version: '2', chainId, verifyingContract: escrow.target as string },
        { ReleaseApproval: [
          { name: 'commitmentId', type: 'uint256' },
          { name: 'milestoneIndex', type: 'uint256' },
          { name: 'migrationRef', type: 'bytes32' },
          { name: 'recipient', type: 'address' },
          { name: 'token', type: 'address' },
          { name: 'amount', type: 'uint256' },
          { name: 'deadline', type: 'uint256' },
        ] },
        approval,
      );
      expect(await escrow.releaseApprovalDigest(1n, 3n, ids.migration, recipient.address, token.target, AMOUNT, 123n)).to.equal(expected);
    });

    it('rejects zero constructor addresses', async function () {
      const { registry, admin } = await loadFixture(deployNexora);
      const factory = await ethers.getContractFactory('EscrowManager');
      await expect(ethers.deployContract('EscrowManager', [ethers.ZeroAddress, registry.target])).to.be.revertedWithCustomError(factory, 'ZeroAddress');
      await expect(ethers.deployContract('EscrowManager', [admin.address, ethers.ZeroAddress])).to.be.revertedWithCustomError(factory, 'ZeroAddress');
    });
  });
});
