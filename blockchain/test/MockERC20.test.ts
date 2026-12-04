import { expect } from 'chai';
import { network } from 'hardhat';
import { ethers, networkHelpers } from './fixture.js';

const { loadFixture } = networkHelpers;

async function deployToken() {
  const [owner, alice, stranger] = await ethers.getSigners();
  const token = await ethers.deployContract('MockERC20', ['NEXORA Test USD', 'tUSD', 6, 1_000_000n * 10n ** 6n, owner.address]);
  return { token, owner, alice, stranger };
}

describe('MockERC20', function () {
  it('mints the configured initial supply with the configured decimals', async function () {
    const { token, owner } = await loadFixture(deployToken);
    expect(await token.name()).to.equal('NEXORA Test USD');
    expect(await token.symbol()).to.equal('tUSD');
    expect(await token.decimals()).to.equal(6n);
    expect(await token.totalSupply()).to.equal(1_000_000n * 10n ** 6n);
    expect(await token.balanceOf(owner.address)).to.equal(1_000_000n * 10n ** 6n);
    expect(await token.maxMintPerCall()).to.equal(1_000_000_000n * 10n ** 6n);
  });

  it('allows a zero initial supply', async function () {
    const [owner] = await ethers.getSigners();
    const token = await ethers.deployContract('MockERC20', ['T', 'T', 18, 0n, owner.address]);
    expect(await token.totalSupply()).to.equal(0n);
  });

  it('lets only the owner mint, in bounded amounts, to real accounts', async function () {
    const { token, owner, alice, stranger } = await loadFixture(deployToken);
    await expect(token.connect(owner).mint(alice.address, 500n))
      .to.emit(token, 'Transfer')
      .withArgs(ethers.ZeroAddress, alice.address, 500n);
    expect(await token.balanceOf(alice.address)).to.equal(500n);

    await expect(token.connect(stranger).mint(stranger.address, 1n))
      .to.be.revertedWithCustomError(token, 'OwnableUnauthorizedAccount')
      .withArgs(stranger.address);
    await expect(token.mint(ethers.ZeroAddress, 1n)).to.be.revertedWithCustomError(token, 'InvalidRecipient');
    await expect(token.mint(alice.address, 0n)).to.be.revertedWithCustomError(token, 'InvalidMintAmount');
    const max = await token.maxMintPerCall();
    await expect(token.mint(alice.address, max + 1n))
      .to.be.revertedWithCustomError(token, 'InvalidMintAmount')
      .withArgs(max + 1n, max);
  });

  it('rejects more than 18 decimals', async function () {
    const [owner] = await ethers.getSigners();
    const factory = await ethers.getContractFactory('MockERC20');
    await expect(ethers.deployContract('MockERC20', ['T', 'T', 19, 0n, owner.address]))
      .to.be.revertedWithCustomError(factory, 'InvalidDecimals')
      .withArgs(19);
  });

  it('recognises only local and Amoy chains as test chains', async function () {
    const { token } = await loadFixture(deployToken);
    expect(await token.isTestChain(31337n)).to.equal(true);
    expect(await token.isTestChain(80002n)).to.equal(true);
    expect(await token.isTestChain(1n)).to.equal(false);
    expect(await token.isTestChain(137n)).to.equal(false);
  });

  it('cannot be deployed on a non-test chain (simulated Polygon mainnet)', async function () {
    const polygon = await network.create({ network: 'hardhatMainnet', override: { chainId: 137 } });
    const [owner] = await polygon.ethers.getSigners();
    expect((await polygon.ethers.provider.getNetwork()).chainId).to.equal(137n);
    const factory = await polygon.ethers.getContractFactory('MockERC20');
    await expect(polygon.ethers.deployContract('MockERC20', ['T', 'T', 6, 1n, owner.address]))
      .to.be.revertedWithCustomError(factory, 'UnsupportedChain')
      .withArgs(137n);
    await polygon.close();
  });
});
