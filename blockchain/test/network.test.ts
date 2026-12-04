import { expect } from 'chai';
import { network } from 'hardhat';

/**
 * Toolchain check for the TypeScript (mocha + ethers) test runner against the
 * in-process simulated network. Contains no NEXORA business logic.
 */
const { ethers } = await network.getOrCreate();

describe('Hardhat network toolchain', function () {
  it('connects to the simulated chain', async function () {
    const { chainId } = await ethers.provider.getNetwork();
    expect(chainId).to.equal(31337n);
  });

  it('provides funded test accounts', async function () {
    const [deployer] = await ethers.getSigners();
    const balance = await ethers.provider.getBalance(deployer.address);
    expect(balance > 0n).to.equal(true);
  });
});
