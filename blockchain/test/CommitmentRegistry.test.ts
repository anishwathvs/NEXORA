import { expect } from 'chai';
import { anyValue } from '@nomicfoundation/hardhat-ethers-chai-matchers/withArgs';
import { AMOUNT, DAY, deployNexora, ethers, networkHelpers, Status, TriggerSource, type RegisterOverrides } from './fixture.js';
import { ids } from './helpers.js';

const { loadFixture, time } = networkHelpers;

describe('CommitmentRegistry', function () {
  describe('registration', function () {
    it('registers a commitment owned by the caller and emits structured events', async function () {
      const { registry, sponsor, recipient, token, params, approverA, approverB, approverC } =
        await loadFixture(deployNexora);
      const p = params();

      await expect(registry.connect(sponsor).register(p))
        .to.emit(registry, 'CommitmentRegistered')
        .withArgs(1n, ids.commitment, sponsor.address, token.target, recipient.address, AMOUNT)
        .and.to.emit(registry, 'CommitmentProjectsLinked')
        .withArgs(1n, ids.sponsorProject, ids.upstreamProject, ids.downstreamProject, 0n)
        .and.to.emit(registry, 'CommitmentApprovalRulesSet')
        .withArgs(1n, [approverA.address, approverB.address, approverC.address], 2, 30n * DAY);

      const c = await registry.getCommitment(1n);
      expect(c.owner).to.equal(sponsor.address);
      expect(c.status).to.equal(Status.Registered);
      expect(c.token).to.equal(token.target);
      expect(c.recipient).to.equal(recipient.address);
      expect(c.amount).to.equal(AMOUNT);
      expect(c.offchainId).to.equal(ids.commitment);
      expect(c.downstreamProjectId).to.equal(ids.downstreamProject);
      expect(c.requiredApprovals).to.equal(2n);
      expect(c.triggeredAt).to.equal(0n);
      expect(await registry.commitmentCount()).to.equal(1n);
      expect(await registry.commitmentIdOf(sponsor.address, ids.commitment)).to.equal(1n);
      expect(await registry.approversOf(1n)).to.deep.equal([approverA.address, approverB.address, approverC.address]);
      expect(await registry.isApprover(1n, approverB.address)).to.equal(true);
      expect(await registry.isApprover(1n, recipient.address)).to.equal(false);
    });

    it('assigns sequential ids to multiple commitments', async function () {
      const { register, registry, stranger } = await loadFixture(deployNexora);
      expect(await register()).to.equal(1n);
      expect(await register({ offchainId: ids.commitment2 })).to.equal(2n);
      // Another owner may use the same off-chain id; it is a separate namespace.
      expect(await register({}, stranger)).to.equal(3n);
      expect(await registry.commitmentCount()).to.equal(3n);
    });

    it('rejects a duplicate registration by the same owner', async function () {
      const { register, registry, sponsor, params } = await loadFixture(deployNexora);
      await register();
      await expect(registry.connect(sponsor).register(params()))
        .to.be.revertedWithCustomError(registry, 'DuplicateRegistration')
        .withArgs(sponsor.address, ids.commitment, 1n);
    });

    it('validates every parameter', async function () {
      const { registry, sponsor, params, recipient, approverA, stranger } = await loadFixture(deployNexora);
      const cases: [RegisterOverrides, string][] = [
        [{ offchainId: ethers.ZeroHash }, 'offchainId'],
        [{ sponsorProjectId: ethers.ZeroHash }, 'sponsorProjectId'],
        [{ upstreamProjectId: ethers.ZeroHash }, 'upstreamProjectId'],
        [{ downstreamProjectId: ids.upstreamProject }, 'downstreamProjectId'],
        [{ token: ethers.ZeroAddress }, 'token'],
        [{ token: stranger.address }, 'token'], // not a contract
        [{ recipient: ethers.ZeroAddress }, 'recipient'],
        [{ amount: 0n }, 'amount'],
        [{ settlementWindow: DAY - 1n }, 'settlementWindow'],
        [{ settlementWindow: 366n * DAY }, 'settlementWindow'],
        [{ approvers: [] }, 'approvers'],
        [{ approvers: Array.from({ length: 21 }, (_, i) => ethers.getAddress(`0x${(i + 1).toString(16).padStart(40, '0')}`)) }, 'approvers'],
        [{ requiredApprovals: 0 }, 'requiredApprovals'],
        [{ requiredApprovals: 4 }, 'requiredApprovals'],
      ];
      for (const [override, name] of cases) {
        await expect(registry.connect(sponsor).register(params(override)), name)
          .to.be.revertedWithCustomError(registry, 'InvalidParameter')
          .withArgs(name);
      }
      // The recipient may never approve its own payout; approvers are unique and non-zero.
      for (const approvers of [
        [approverA.address, recipient.address],
        [approverA.address, approverA.address],
        [approverA.address, ethers.ZeroAddress],
      ]) {
        await expect(registry.connect(sponsor).register(params({ approvers, requiredApprovals: 1 }))).to.be.revertedWithCustomError(
          registry,
          'InvalidApprover',
        );
      }
    });

    it('only links a parent whose downstream project is the child upstream project', async function () {
      const { register, registry, sponsor, params } = await loadFixture(deployNexora);
      const parent = await register();
      await expect(
        registry.connect(sponsor).register(params({ offchainId: ids.child, parentId: 99n })),
      ).to.be.revertedWithCustomError(registry, 'InvalidParent').withArgs(99n);
      // Wrong linkage: child's upstream is not the parent's downstream.
      await expect(
        registry.connect(sponsor).register(params({ offchainId: ids.child, parentId: parent })),
      ).to.be.revertedWithCustomError(registry, 'InvalidParent').withArgs(parent);
      await expect(
        registry.connect(sponsor).register(
          params({
            offchainId: ids.child,
            parentId: parent,
            upstreamProjectId: ids.downstreamProject,
            downstreamProjectId: ids.thirdProject,
          }),
        ),
      ).to.emit(registry, 'CommitmentProjectsLinked');
    });

    it('reverts for unknown commitments', async function () {
      const { registry } = await loadFixture(deployNexora);
      await expect(registry.getCommitment(1n)).to.be.revertedWithCustomError(registry, 'UnknownCommitment').withArgs(1n);
      await expect(registry.approversOf(7n)).to.be.revertedWithCustomError(registry, 'UnknownCommitment');
      expect(await registry.statusOf(1n)).to.equal(Status.None);
    });
  });

  describe('activation and cancellation', function () {
    it('lets only the owner activate, once', async function () {
      const { register, registry, sponsor, stranger, admin } = await loadFixture(deployNexora);
      const id = await register();
      for (const s of [stranger, admin]) {
        await expect(registry.connect(s).activate(id))
          .to.be.revertedWithCustomError(registry, 'NotCommitmentOwner')
          .withArgs(id, s.address);
      }
      await expect(registry.connect(sponsor).activate(id)).to.emit(registry, 'CommitmentActivated').withArgs(id, sponsor.address);
      expect(await registry.statusOf(id)).to.equal(Status.Active);
      await expect(registry.connect(sponsor).activate(id))
        .to.be.revertedWithCustomError(registry, 'InvalidStatus')
        .withArgs(id, Status.Active);
    });

    it('lets only the owner cancel, and only before the trigger', async function () {
      const { register, registry, sponsor, oracle, stranger } = await loadFixture(deployNexora);
      const a = await register();
      await expect(registry.connect(stranger).cancel(a)).to.be.revertedWithCustomError(registry, 'NotCommitmentOwner');
      await expect(registry.connect(sponsor).cancel(a)).to.emit(registry, 'CommitmentCancelled').withArgs(a, sponsor.address);
      await expect(registry.connect(sponsor).activate(a)).to.be.revertedWithCustomError(registry, 'InvalidStatus');

      const b = await register({ offchainId: ids.commitment2 });
      await registry.connect(sponsor).activate(b);
      await registry.connect(oracle).trigger(b, ids.event);
      await expect(registry.connect(sponsor).cancel(b))
        .to.be.revertedWithCustomError(registry, 'InvalidStatus')
        .withArgs(b, Status.Triggered);
    });
  });

  describe('triggering', function () {
    it('lets the event oracle trigger an active commitment and opens the settlement window', async function () {
      const { register, registry, sponsor, oracle } = await loadFixture(deployNexora);
      const id = await register();
      await registry.connect(sponsor).activate(id);
      const tx = registry.connect(oracle).trigger(id, ids.event);
      await expect(tx)
        .to.emit(registry, 'CommitmentTriggered')
        .withArgs(id, ids.event, TriggerSource.Oracle, oracle.address, anyValue);
      const c = await registry.getCommitment(id);
      expect(c.status).to.equal(Status.Triggered);
      expect(c.triggerRef).to.equal(ids.event);
      expect(c.expiresAt).to.equal(c.triggeredAt + 30n * DAY);
    });

    it('lets the owner trigger and refuses anyone else', async function () {
      const { register, registry, sponsor, stranger, approverA } = await loadFixture(deployNexora);
      const id = await register();
      await registry.connect(sponsor).activate(id);
      for (const s of [stranger, approverA]) {
        await expect(registry.connect(s).trigger(id, ids.event))
          .to.be.revertedWithCustomError(registry, 'NotAuthorizedToTrigger')
          .withArgs(id, s.address);
      }
      await expect(registry.connect(sponsor).trigger(id, ethers.ZeroHash))
        .to.be.revertedWithCustomError(registry, 'InvalidParameter')
        .withArgs('triggerRef');
      await expect(registry.connect(sponsor).trigger(id, ids.event))
        .to.emit(registry, 'CommitmentTriggered')
        .withArgs(id, ids.event, TriggerSource.Owner, sponsor.address, anyValue);
    });

    it('does not trigger a commitment that is not active', async function () {
      const { register, registry, oracle, sponsor } = await loadFixture(deployNexora);
      const id = await register();
      await expect(registry.connect(oracle).trigger(id, ids.event))
        .to.be.revertedWithCustomError(registry, 'InvalidStatus')
        .withArgs(id, Status.Registered);
      await registry.connect(sponsor).activate(id);
      await registry.connect(oracle).trigger(id, ids.event);
      await expect(registry.connect(oracle).trigger(id, ids.event))
        .to.be.revertedWithCustomError(registry, 'InvalidStatus')
        .withArgs(id, Status.Triggered);
    });
  });

  describe('execution and expiry', function () {
    it('refuses markMilestoneReleased from anyone but the bound EscrowManager, including the admin', async function () {
      const { triggeredAndFunded, registry, admin, sponsor, oracle } = await loadFixture(deployNexora);
      const id = await triggeredAndFunded();
      for (const s of [admin, sponsor, oracle]) {
        await expect(registry.connect(s).markMilestoneReleased(id, 0n, ids.migration))
          .to.be.revertedWithCustomError(registry, 'NotEscrowManager')
          .withArgs(s.address);
      }
    });

    it('binds the EscrowManager exactly once, by the admin', async function () {
      const { registry, admin, stranger } = await loadFixture(deployNexora);
      await expect(registry.connect(admin).bindEscrowManager(stranger.address)).to.be.revertedWithCustomError(
        registry,
        'EscrowManagerAlreadyBound',
      );
      const fresh = await ethers.deployContract('CommitmentRegistry', [admin.address]);
      await expect(fresh.connect(stranger).bindEscrowManager(stranger.address))
        .to.be.revertedWithCustomError(fresh, 'AccessControlUnauthorizedAccount')
        .withArgs(stranger.address, ethers.ZeroHash);
      await expect(fresh.bindEscrowManager(ethers.ZeroAddress)).to.be.revertedWithCustomError(fresh, 'ZeroAddress');
      // Unbound registry: nobody can execute.
      await expect(fresh.markMilestoneReleased(1n, 0n, ids.migration)).to.be.revertedWithCustomError(fresh, 'NotEscrowManager');
    });

    it('enforces its own execution rules independently of the EscrowManager', async function () {
      // A registry bound to a plain account, to exercise the registry's checks directly.
      const { admin, sponsor, oracle, stranger, params } = await loadFixture(deployNexora);
      const settler = stranger;
      const reg = await ethers.deployContract('CommitmentRegistry', [admin.address]);
      await reg.bindEscrowManager(settler.address);
      await reg.grantRole(await reg.TRIGGER_ROLE(), oracle.address);
      const register = async (offchainId: string) => {
        const id = await reg.connect(sponsor).register.staticCall(params({ offchainId }));
        await reg.connect(sponsor).register(params({ offchainId }));
        await reg.connect(sponsor).activate(id);
        return id;
      };

      const a = await register(ids.commitment);
      await expect(reg.connect(settler).markMilestoneReleased(a, 0n, ids.migration))
        .to.be.revertedWithCustomError(reg, 'InvalidStatus')
        .withArgs(a, Status.Active);
      await reg.connect(oracle).trigger(a, ids.event);
      await expect(reg.connect(settler).markMilestoneReleased(a, 0n, ethers.ZeroHash))
        .to.be.revertedWithCustomError(reg, 'InvalidParameter')
        .withArgs('executionRef');
      await expect(reg.connect(settler).markMilestoneReleased(a, 0n, ids.migration))
        .to.emit(reg, 'CommitmentExecuted')
        .withArgs(a, ids.migration, anyValue);
      // Duplicate execution is impossible.
      await expect(reg.connect(settler).markMilestoneReleased(a, 0n, ids.otherMigration))
        .to.be.revertedWithCustomError(reg, 'InvalidStatus')
        .withArgs(a, Status.Executed);

      const b = await register(ids.commitment2);
      await reg.connect(oracle).trigger(b, ids.event);
      const { expiresAt } = await reg.getCommitment(b);
      await time.increaseTo(expiresAt + 1n);
      await expect(reg.connect(settler).markMilestoneReleased(b, 0n, ids.migration))
        .to.be.revertedWithCustomError(reg, 'SettlementWindowClosed')
        .withArgs(b, expiresAt);
    });

    it('expires a triggered commitment only after its settlement window', async function () {
      const { triggeredAndFunded, registry, stranger } = await loadFixture(deployNexora);
      const id = await triggeredAndFunded();
      const { expiresAt } = await registry.getCommitment(id);
      await expect(registry.connect(stranger).expire(id))
        .to.be.revertedWithCustomError(registry, 'SettlementWindowOpen')
        .withArgs(id, expiresAt);
      await time.increaseTo(expiresAt + 1n);
      await expect(registry.connect(stranger).expire(id)).to.emit(registry, 'CommitmentExpired').withArgs(id, stranger.address);
      expect(await registry.statusOf(id)).to.equal(Status.Expired);
      await expect(registry.connect(stranger).expire(id)).to.be.revertedWithCustomError(registry, 'InvalidStatus');
    });

    it('does not expire commitments that never triggered', async function () {
      const { register, registry, stranger } = await loadFixture(deployNexora);
      const id = await register();
      await expect(registry.connect(stranger).expire(id))
        .to.be.revertedWithCustomError(registry, 'InvalidStatus')
        .withArgs(id, Status.Registered);
    });
  });

  describe('pause', function () {
    it('blocks state changes while paused and resumes after unpause', async function () {
      const { register, registry, admin, sponsor, oracle, params } = await loadFixture(deployNexora);
      const id = await register();
      await registry.connect(admin).pause();
      await expect(registry.connect(sponsor).register(params({ offchainId: ids.commitment2 }))).to.be.revertedWithCustomError(
        registry,
        'EnforcedPause',
      );
      await expect(registry.connect(sponsor).activate(id)).to.be.revertedWithCustomError(registry, 'EnforcedPause');
      await expect(registry.connect(sponsor).cancel(id)).to.be.revertedWithCustomError(registry, 'EnforcedPause');
      await expect(registry.connect(oracle).trigger(id, ids.event)).to.be.revertedWithCustomError(registry, 'EnforcedPause');
      await registry.connect(admin).unpause();
      await expect(registry.connect(sponsor).activate(id)).to.emit(registry, 'CommitmentActivated');
    });

    it('restricts pausing to pausers and unpausing to the admin', async function () {
      const { registry, admin, stranger, oracle } = await loadFixture(deployNexora);
      const PAUSER = await registry.PAUSER_ROLE();
      await expect(registry.connect(stranger).pause())
        .to.be.revertedWithCustomError(registry, 'AccessControlUnauthorizedAccount')
        .withArgs(stranger.address, PAUSER);
      await registry.connect(admin).grantRole(PAUSER, oracle.address);
      await registry.connect(oracle).pause();
      await expect(registry.connect(oracle).unpause())
        .to.be.revertedWithCustomError(registry, 'AccessControlUnauthorizedAccount')
        .withArgs(oracle.address, ethers.ZeroHash);
      await registry.connect(admin).unpause();
      expect(await registry.paused()).to.equal(false);
    });

    it('rejects a zero admin at deployment', async function () {
      const factory = await ethers.getContractFactory('CommitmentRegistry');
      await expect(ethers.deployContract('CommitmentRegistry', [ethers.ZeroAddress])).to.be.revertedWithCustomError(
        factory,
        'ZeroAddress',
      );
    });
  });
});
