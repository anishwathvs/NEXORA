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
 *   NEXORA_RELAYER             relayer address (optional; checked to hold no role)
 *   NEXORA_DEPLOY_MOCK_TOKEN   "true" | "false" (default: true locally, false on Amoy)
 *   NEXORA_TOKEN_OWNER         owner of the test token, i.e. the faucet account that
 *                              may mint it (default: the admin). Use a separate
 *                              account so the backend faucet never holds the admin key.
 *   NEXORA_MIN_DEPLOYER_BALANCE minimum deployer balance in POL/ETH (default 0.1 on Amoy)
 *   NEXORA_CONFIRM_DEPLOY      must equal the network name to deploy to a public network
 *
 * The deployer key and RPC URL come from the Hardhat keystore or blockchain/.env
 * (see hardhat.config.ts); this script never reads or prints them.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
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

interface RecordedTransaction {
  futureId: string;
  hash: string;
  blockNumber: number;
  contractAddress?: string;
}

/** Every transaction in an Ignition journal, with its receipt re-read from the RPC. */
async function confirmedTransactions(journalFile: string): Promise<RecordedTransaction[]> {
  const lines = (await readFile(journalFile, 'utf8')).split('\n').filter(Boolean);
  const confirmed = lines
    .map((line) => JSON.parse(line) as { type?: string; futureId?: string; hash?: string })
    .filter((entry) => entry.type === 'TRANSACTION_CONFIRM' && entry.futureId && entry.hash);
  const result: RecordedTransaction[] = [];
  for (const entry of confirmed) {
    const receipt = await ethers.provider.getTransactionReceipt(entry.hash!);
    if (!receipt) fail(`Transaction ${entry.hash} (${entry.futureId}) has no receipt on the RPC.`);
    if (receipt.status !== 1) fail(`Transaction ${entry.hash} (${entry.futureId}) reverted.`);
    result.push({
      futureId: entry.futureId!,
      hash: receipt.hash,
      blockNumber: receipt.blockNumber,
      ...(receipt.contractAddress ? { contractAddress: ethers.getAddress(receipt.contractAddress) } : {}),
    });
  }
  return result;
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
  const relayer = process.env.NEXORA_RELAYER?.trim() ? address('NEXORA_RELAYER') : null;
  if (admin !== deployer.address) {
    fail(
      `NEXORA_ADMIN (${admin}) must be the deployer (${deployer.address}) for the initial deployment: ` +
        'the admin binds the EscrowManager and grants the oracle role. Hand admin rights to a multisig afterwards.',
    );
  }

  const mockFlag = process.env.NEXORA_DEPLOY_MOCK_TOKEN?.trim();
  if (mockFlag && mockFlag !== 'true' && mockFlag !== 'false') fail('NEXORA_DEPLOY_MOCK_TOKEN must be "true" or "false".');
  const deployMockToken = mockFlag ? mockFlag === 'true' : !target.live;
  const tokenOwner = deployMockToken ? address('NEXORA_TOKEN_OWNER', admin) : null;
  if (target.live && tokenOwner === admin) {
    // Not fatal: the admin may mint by hand. It must not become FAUCET_PRIVATE_KEY.
    console.log('Note: the test token will be owned by the admin. Set NEXORA_TOKEN_OWNER to a separate faucet account if the backend faucet should mint.');
  }

  const gasSymbol = target.live ? 'POL' : 'ETH';
  const minBalanceRaw = process.env.NEXORA_MIN_DEPLOYER_BALANCE?.trim() || (target.live ? '0.1' : '0');
  let minBalance: bigint;
  try {
    minBalance = ethers.parseEther(minBalanceRaw);
  } catch {
    fail('NEXORA_MIN_DEPLOYER_BALANCE must be a decimal amount.');
  }
  const balance = await ethers.provider.getBalance(deployer.address);
  if (balance === 0n || balance < minBalance) {
    fail(
      `Deployer ${deployer.address} holds ${ethers.formatEther(balance)} ${gasSymbol}; at least ${minBalanceRaw} ${gasSymbol} is required for gas.` +
        (target.live ? ' Request test POL from the Polygon faucet (https://faucet.polygon.technology).' : ''),
    );
  }

  // The oracle and relayer keys live on the backend server; they must not be
  // the admin, which can rebind contracts and grant roles.
  if (target.live && eventOracle === admin) fail('NEXORA_EVENT_ORACLE must be a separate account from the admin on public networks.');
  if (target.live && relayer && relayer === admin) fail('NEXORA_RELAYER must be a separate account from the admin on public networks.');
  for (const [label, who] of [['event oracle', eventOracle], ['relayer', relayer], ['test-token owner (faucet)', tokenOwner]] as const) {
    if (who && (await ethers.provider.getBalance(who)) === 0n) {
      if (target.live) fail(`The ${label} (${who}) has no ${gasSymbol} for gas; fund it before deploying.`);
    }
  }

  // Estimated cost of every transaction the deployment sends, at the RPC's
  // current fee level, plus a 30% margin for fee movement.
  const feeData = await ethers.provider.getFeeData();
  const feePerGas = feeData.maxFeePerGas ?? feeData.gasPrice ?? 0n;
  const estimateDeploy = async (name: string, args: unknown[]) => {
    const factory = await ethers.getContractFactory(name);
    const tx = await factory.getDeployTransaction(...args);
    return ethers.provider.estimateGas({ ...tx, from: deployer.address });
  };
  const gasUnits =
    (await estimateDeploy('CommitmentRegistry', [admin])) +
    // The real registry address does not exist yet; any non-zero address gives the same cost.
    (await estimateDeploy('EscrowManager', [admin, deployer.address])) +
    (deployMockToken ? await estimateDeploy('MockERC20', ['NEXORA Test USD', 'tUSD', 6, 1_000_000n * 10n ** 6n, tokenOwner]) : 0n) +
    // bindEscrowManager + grantRole(TRIGGER_ROLE)
    200_000n;
  const estimatedCost = (gasUnits * feePerGas * 130n) / 100n;
  if (balance < estimatedCost) {
    fail(
      `Deployer ${deployer.address} holds ${ethers.formatEther(balance)} ${gasSymbol}; the deployment needs about ` +
        `${ethers.formatEther(estimatedCost)} ${gasSymbol} (${gasUnits} gas at ${ethers.formatUnits(feePerGas, 'gwei')} gwei, +30% margin).`,
    );
  }

  const warnings: string[] = [];
  if (!relayer) warnings.push('NEXORA_RELAYER is not set; its role assignments will not be checked.');
  else if (relayer === eventOracle) warnings.push('The relayer and the event oracle are the same account; use separate keys.');

  console.log(`NEXORA deployment plan
  network         ${networkName} (chain id ${chainId})
  deployer/admin  ${deployer.address}
  balance         ${ethers.formatEther(balance)} ${gasSymbol}
  estimated cost  ${ethers.formatEther(estimatedCost)} ${gasSymbol} (${gasUnits} gas at ${ethers.formatUnits(feePerGas, 'gwei')} gwei, +30%)
  event oracle    ${eventOracle}
  relayer         ${relayer ?? '(not set)'}
  contracts       CommitmentRegistry, EscrowManager${deployMockToken ? `, MockERC20 (test token, owner ${tokenOwner})` : ''}`);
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
            parameters: { NexoraMockToken: { owner: tokenOwner! } },
            displayUi: true,
            deploymentId,
          })
        ).token
      : null;

    // ─── Post-deployment checks ────────────────────────────────────────────
    const registryAddress = await registry.getAddress();
    const escrowAddress = await escrow.getAddress();
    const tokenAddress = token ? await token.getAddress() : null;

    // Transaction hashes come from Ignition's journal; each receipt is then
    // fetched again from the RPC so the record holds only confirmed data.
    const journalDir = path.resolve(import.meta.dirname, '..', 'ignition', 'deployments', deploymentId ?? `chain-${chainId}`);
    const transactions = await confirmedTransactions(path.join(journalDir, 'journal.jsonl'));
    const deployTx = (futureId: string) => transactions.find((t) => t.futureId === futureId && t.contractAddress);

    const roles = {
      trigger: await registry.TRIGGER_ROLE(),
      pauser: await registry.PAUSER_ROLE(),
    };
    const checks: [string, boolean][] = [
      ['registry bytecode present', (await ethers.provider.getCode(registryAddress)) !== '0x'],
      ['escrow bytecode present', (await ethers.provider.getCode(escrowAddress)) !== '0x'],
      ...(tokenAddress ? [['token bytecode present', (await ethers.provider.getCode(tokenAddress)) !== '0x'] as [string, boolean]] : []),
      ['registry deployment receipt confirmed', deployTx('Nexora#CommitmentRegistry')?.contractAddress === registryAddress],
      ['escrow deployment receipt confirmed', deployTx('Nexora#EscrowManager')?.contractAddress === escrowAddress],
      ...(tokenAddress ? [['token deployment receipt confirmed', deployTx('NexoraMockToken#MockERC20')?.contractAddress === tokenAddress] as [string, boolean]] : []),
      ...(token ? [['token owned by the faucet account', (await token.owner()) === tokenOwner] as [string, boolean]] : []),
      ['oracle does not hold registry admin role', eventOracle === admin || !(await registry.hasRole(ethers.ZeroHash, eventOracle))],
      ['oracle does not hold pauser role', eventOracle === admin || !(await registry.hasRole(roles.pauser, eventOracle))],
      ...(relayer && relayer !== admin
        ? ([
            ['relayer holds no registry role', !(await registry.hasRole(ethers.ZeroHash, relayer)) && !(await registry.hasRole(roles.pauser, relayer)) && (relayer === eventOracle || !(await registry.hasRole(roles.trigger, relayer)))],
            ['relayer holds no escrow role', !(await escrow.hasRole(ethers.ZeroHash, relayer)) && !(await escrow.hasRole(roles.pauser, relayer))],
          ] as [string, boolean][])
        : []),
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
      ...(relayer ? { relayer } : {}),
      ...(tokenOwner ? { tokenOwner } : {}),
      contracts: {
        CommitmentRegistry: registryAddress,
        EscrowManager: escrowAddress,
        ...(tokenAddress ? { MockERC20: tokenAddress } : {}),
      },
      transactions,
      eip712: { name: 'NEXORA Escrow', version: '2', chainId: Number(chainId), verifyingContract: escrowAddress },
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
