import { expect } from 'chai';
import type { ContractTransactionResponse, Interface, Log } from 'ethers';
import { AMOUNT, deployNexora, networkHelpers, Status } from './fixture.js';
import { ids } from './helpers.js';

const { loadFixture } = networkHelpers;

/**
 * The event stream documented in docs/blockchain-integration.md, as the
 * backend listener would read it: one transaction at a time, logs decoded
 * with the exported ABIs, in emission order.
 */
describe('Backend listener contract (event stream)', function () {
  it('emits the documented events for the full commitment lifecycle and chain reaction', async function () {
    const { registry, escrow, token, sponsor, oracle, relayer, params, register, approvals } = await loadFixture(deployNexora);
    const ifaces: [string, Interface][] = [
      [String(registry.target).toLowerCase(), registry.interface],
      [String(escrow.target).toLowerCase(), escrow.interface],
    ];
    const decode = async (tx: Promise<ContractTransactionResponse>) => {
      const receipt = await (await tx).wait();
      return (receipt?.logs ?? [])
        .map((log: Log) => {
          const iface = ifaces.find(([address]) => address === log.address.toLowerCase())?.[1];
          return iface?.parseLog(log)?.name;
        })
        .filter(Boolean);
    };

    // 1. Registration → link on-chain id to the off-chain commitment.
    expect(await decode(registry.connect(sponsor).register(params()))).to.deep.equal([
      'CommitmentRegistered',
      'CommitmentProjectsLinked',
      'CommitmentApprovalRulesSet',
      'CommitmentMilestonesSet',
    ]);
    const id = await registry.commitmentIdOf(sponsor.address, ids.commitment);
    expect(id).to.equal(1n);

    // 2. Activation.
    expect(await decode(registry.connect(sponsor).activate(id))).to.deep.equal(['CommitmentActivated']);

    // 3. Deposits → EscrowService.confirmRecord; EscrowFunded when complete.
    expect(await decode(escrow.connect(sponsor).deposit(id, AMOUNT - 1n))).to.deep.equal(['Deposited']);
    expect(await decode(escrow.connect(sponsor).deposit(id, 1n))).to.deep.equal(['Deposited', 'EscrowFunded']);

    // 4. Trigger reported by the event oracle.
    expect(await decode(registry.connect(oracle).trigger(id, ids.event))).to.deep.equal(['CommitmentTriggered']);

    // 5. Settlement → ExecutionsService.markSubmitted / markConfirmed.
    const signed = await approvals(id);
    expect(
      await decode(escrow.connect(relayer).release(id, 0n, ids.migration, signed.deadline, signed.signers, signed.signatures)),
    ).to.deep.equal(['MilestoneReleased', 'CommitmentExecuted', 'FundsReleased']);
    expect(await token.balanceOf(escrow.target)).to.equal(0n);

    // 6. Chain reaction: a child registered against the executed parent can be
    //    triggered by anyone, with the parent's migration as its trigger ref.
    const child = await register({
      offchainId: ids.child,
      parentId: id,
      upstreamProjectId: ids.downstreamProject,
      downstreamProjectId: ids.thirdProject,
    });
    await registry.connect(sponsor).activate(child);
    expect(await decode(registry.connect(relayer).triggerByParent(child))).to.deep.equal(['CommitmentTriggered']);
    const c = await registry.getCommitment(child);
    expect(c.status).to.equal(Status.Triggered);
    expect(c.triggerRef).to.equal(ids.migration);
  });
});
