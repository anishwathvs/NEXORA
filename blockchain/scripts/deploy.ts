/**
 * Deploys the NEXORA contracts after checking the network and configuration.
 *
 *   npx hardhat run scripts/deploy.ts --network localhost
 *   npx hardhat run scripts/deploy.ts --network amoy             # dry run: checks only
 *   NEXORA_CONFIRM_DEPLOY=amoy npx hardhat run scripts/deploy.ts --network amoy
 *
 * Configuration (environment, never secrets):
 *   NEXORA_ADMIN               admin address (required on Amoy; must be the deployer)
 *   NEXORA_EVENT_ORACLE        TRIGGER_ROLE holder (required on Amoy)
 *   NEXORA_DEPLOY_MOCK_TOKEN   "true" | "false" (default: true locally, false on Amoy)
 *   NEXORA_CONFIRM_DEPLOY      must equal the network name to deploy to a public network
 *
 * The deployer key and RPC URL come from the Hardhat keystore or blockchain/.env
 * (see hardhat.config.ts); this script never reads or prints them.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { network } from 'hardhat';
import MockTokenModule from '../ignition/modules/MockToken.js';
import NexoraModule from '../ignition/modules/Nexora.js';

interface Target {
  chainId: bigint;
  live: boolean;
  writeRecord: boolean;
}

const TARGETS: Record<string, Target> = {
  default: { chainId: 31337n, live: false, writeRecord: false },
  hardhatMainnet: { chainId: 31337n, live: false, writeRecord: false },
  localhost: { chainId: 31337n, live: false, writeRecord: true },
  amoy: { chainId: 80002n, live: true, writeRecord: true },
};

class PreflightError extends Error {}

function fail(message: string): never {
  throw new PreflightError(message);
}

const connection = await network.getOrCreate();
const { ethers, ignition, networkName } = connection;

try {
  // ─── Preflight ─────────────────────────────────────────────────────────
  const target = TARGETS[networkName] ?? fail(`Unsupported network "${networkName}". Use one of: ${Object.keys(TARGETS).join(', ')}.`);
  const { chainId } = await ethers.provider.getNetwork();
  if (chainId !== target.chainId) {
    fail(`Network "${networkName}" reports chain id ${chainId}, expected ${target.chainId}. Check the RPC URL.`);
  }

  const [deployer] = await ethers.getSigners();
  if (!deployer) fail('No deployer account is configured for this network.');

  const address = (name: string, fallback?: string) => {
    const raw = process.env[name]?.trim() || fallback;
    if (!raw) fail(`${name} is required on ${networkName}.`);
    if (!ethers.isAddress(raw) || BigInt(raw) === 0n) fail(`${name} is not a valid non-zero address.`);
    return ethers.getAddress(raw);
  };
  const admin = address('NEXORA_ADMIN', target.live ? undefined : deployer.address);
  const eventOracle = address('NEXORA_EVENT_ORACLE', target.live ? undefined : deployer.address);
  if (admin !== deployer.address) {
    fail(
      `NEXORA_ADMIN (${admin}) must be the deployer (${deployer.address}) for the initial deployment: ` +
        'the admin binds the EscrowManager and grants the oracle role. Hand admin rights to a multisig afterwards.',
    );
  }

  const mockFlag = process.env.NEXORA_DEPLOY_MOCK_TOKEN?.trim();
  if (mockFlag && mockFlag !== 'true' && mockFlag !== 'false') fail('NEXORA_DEPLOY_MOCK_TOKEN must be "true" or "false".');
  const deployMockToken = mockFlag ? mockFlag === 'true' : !target.live;

  const balance = await ethers.provider.getBalance(deployer.address);
  if (balance === 0n) fail(`Deployer ${deployer.address} has no ${target.live ? 'POL' : 'ETH'} for gas.`);

  const warnings: string[] = [];
  if (target.live && eventOracle === admin) warnings.push('The event oracle and the admin are the same account; use separate keys.');

  console.log(`NEXORA deployment plan
  network         ${networkName} (chain id ${chainId})
  deployer/admin  ${deployer.address}
  balance         ${ethers.formatEther(balance)}
  event oracle    ${eventOracle}
  contracts       CommitmentRegistry, EscrowManager${deployMockToken ? ', MockERC20 (test token)' : ''}`);
  for (const w of warnings) console.log(`  warning         ${w}`);

  if (target.live && process.env.NEXORA_CONFIRM_DEPLOY !== networkName) {
    console.log(`\nDry run: nothing was deployed. Set NEXORA_CONFIRM_DEPLOY=${networkName} to deploy.`);
    process.exitCode = 0;
  } else {
    // ─── Deploy ────────────────────────────────────────────────────────────
    // The listener starts reading logs here (CHAIN_START_BLOCK).
    const startBlock = await ethers.provider.getBlockNumber();
    // A local node starts from an empty chain each time, so a journal from an
    // earlier run would point at contracts that no longer exist. Public
    // networks keep Ignition's default journal, which makes re-runs resume.
    const deploymentId = target.live ? undefined : `${networkName}-${Date.now()}`;
    const { registry, escrow } = await ignition.deploy(NexoraModule, {
      parameters: { Nexora: { admin, eventOracle } },
      displayUi: true,
      deploymentId,
    });
    const token = deployMockToken
      ? (
          await ignition.deploy(MockTokenModule, {
            parameters: { NexoraMockToken: { owner: admin } },
            displayUi: true,
            deploymentId,
          })
        ).token
      : null;

    // ─── Post-deployment checks ────────────────────────────────────────────
    const registryAddress = await registry.getAddress();
    const escrowAddress = await escrow.getAddress();
    const checks: [string, boolean][] = [
      ['registry bound to escrow', (await registry.escrowManager()) === escrowAddress],
      ['escrow points at registry', (await escrow.registry()) === registryAddress],
      ['admin holds registry admin role', await registry.hasRole(ethers.ZeroHash, admin)],
      ['admin holds escrow admin role', await escrow.hasRole(ethers.ZeroHash, admin)],
      ['oracle holds TRIGGER_ROLE', await registry.hasRole(await registry.TRIGGER_ROLE(), eventOracle)],
    ];
    for (const [label, ok] of checks) console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${label}`);
    if (checks.some(([, ok]) => !ok)) fail('Post-deployment checks failed.');

    const record = {
      network: networkName,
      chainId: Number(chainId),
      deployedAt: new Date().toISOString(),
      startBlock,
      admin,
      eventOracle,
      contracts: {
        CommitmentRegistry: registryAddress,
        EscrowManager: escrowAddress,
        ...(token ? { MockERC20: await token.getAddress() } : {}),
      },
      eip712: { name: 'NEXORA Escrow', version: '1', chainId: Number(chainId), verifyingContract: escrowAddress },
    };
    console.log(JSON.stringify(record, null, 2));
    if (target.writeRecord) {
      const dir = path.resolve(import.meta.dirname, '..', 'deployments');
      await mkdir(dir, { recursive: true });
      const file = path.join(dir, `${networkName}.json`);
      await writeFile(file, `${JSON.stringify(record, null, 2)}\n`);
      console.log(`Wrote ${path.relative(process.cwd(), file)}`);
    }
  }
} catch (error) {
  if (error instanceof PreflightError) {
    console.error(`Preflight failed: ${error.message}\nNothing was deployed.`);
    process.exitCode = 1;
  } else {
    throw error;
  }
} finally {
  await connection.close();
}
