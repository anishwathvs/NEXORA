/**
 * Read-only check of a recorded NEXORA deployment. Sends no transaction and
 * needs no private key.
 *
 *   npx hardhat run scripts/verify-deployment.ts --network amoy
 *   npx hardhat run scripts/verify-deployment.ts --network localhost
 *
 * Optional environment:
 *   NEXORA_RELAYER              relayer address; checked to hold no role and some gas
 *   NEXORA_INSPECT_COMMITMENTS  comma-separated on-chain commitment ids whose
 *                               status, escrow balance and event history to print
 *   NEXORA_INSPECT_TX           comma-separated transaction hashes whose receipts
 *                               and NEXORA events to print
 *
 * It reads deployments/<network>.json and checks, against the RPC:
 *  - the chain id;
 *  - every recorded transaction receipt (status, block, created address);
 *  - contract bytecode;
 *  - the registry ↔ escrow binding;
 *  - admin, oracle and relayer roles (oracle: TRIGGER_ROLE only; relayer: none);
 *  - the EIP-712 domain the backend and wallets sign against.
 * Exits with status 1 if any check fails.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { network } from 'hardhat';

interface DeploymentRecord {
  network: string;
  chainId: number;
  startBlock: number;
  admin: string;
  eventOracle: string;
  relayer?: string;
  tokenOwner?: string;
  contracts: { CommitmentRegistry: string; EscrowManager: string; MockERC20?: string };
  transactions?: { futureId: string; hash: string; blockNumber: number; contractAddress?: string }[];
  eip712: { name: string; version: string; chainId: number; verifyingContract: string };
}

const STATUS = ['None', 'Registered', 'Active', 'Triggered', 'Executed', 'Cancelled', 'Expired'];
const MILESTONE_STATUS = ['None', 'Pending', 'Open', 'Released', 'Expired'];

const connection = await network.getOrCreate();
const { ethers, networkName } = connection;
const results: [string, boolean, string?][] = [];
const check = (label: string, ok: boolean, detail?: string) => results.push([label, ok, detail]);

try {
  const file = path.resolve(import.meta.dirname, '..', 'deployments', `${networkName}.json`);
  const record = JSON.parse(await readFile(file, 'utf8')) as DeploymentRecord;
  const { chainId } = await ethers.provider.getNetwork();
  check(`chain id ${chainId} matches the record (${record.chainId})`, Number(chainId) === record.chainId);
  const head = await ethers.provider.getBlockNumber();
  const finalized = await ethers.provider.getBlock('finalized').catch(() => null);
  console.log(`RPC head block ${head}${finalized ? `, finalized ${finalized.number}` : ''}`);

  const { CommitmentRegistry, EscrowManager, MockERC20 } = record.contracts;
  for (const [name, address] of Object.entries(record.contracts)) {
    const code = await ethers.provider.getCode(address);
    check(`${name} ${address} has bytecode`, code !== '0x', `${(code.length - 2) / 2} bytes`);
  }

  for (const tx of record.transactions ?? []) {
    const receipt = await ethers.provider.getTransactionReceipt(tx.hash);
    const ok =
      receipt !== null &&
      receipt.status === 1 &&
      receipt.blockNumber === tx.blockNumber &&
      (!tx.contractAddress || ethers.getAddress(receipt.contractAddress ?? ethers.ZeroAddress) === tx.contractAddress);
    check(`${tx.futureId} tx ${tx.hash} confirmed in block ${tx.blockNumber}`, ok, receipt ? `status ${receipt.status}` : 'no receipt');
  }
  const DEPLOY_FUTURES: Record<string, string> = {
    CommitmentRegistry: 'Nexora#CommitmentRegistry',
    EscrowManager: 'Nexora#EscrowManager',
    MockERC20: 'NexoraMockToken#MockERC20',
  };
  if (record.transactions) {
    for (const [name, address] of Object.entries(record.contracts)) {
      const created = record.transactions.find((t) => t.futureId === DEPLOY_FUTURES[name])?.contractAddress;
      check(`${name} address was created by its recorded deployment transaction`, created === address, created ? `receipt created ${created}` : 'no deployment transaction recorded');
    }
  }
  if (!record.transactions) check('deployment record lists its transactions', false, 'redeploy with the current scripts/deploy.ts');

  const registry = await ethers.getContractAt('CommitmentRegistry', CommitmentRegistry);
  const escrow = await ethers.getContractAt('EscrowManager', EscrowManager);
  check('registry is bound to the escrow', (await registry.escrowManager()) === EscrowManager);
  check('escrow points at the registry', (await escrow.registry()) === CommitmentRegistry);

  const ADMIN = ethers.ZeroHash;
  const TRIGGER = await registry.TRIGGER_ROLE();
  const PAUSER = await registry.PAUSER_ROLE();
  const oracle = record.eventOracle;
  check('admin holds the registry admin role', await registry.hasRole(ADMIN, record.admin));
  check('admin holds the escrow admin role', await escrow.hasRole(ADMIN, record.admin));
  check('oracle holds TRIGGER_ROLE', await registry.hasRole(TRIGGER, oracle));
  if (record.chainId !== 31337) {
    check('oracle is not the admin', oracle !== record.admin);
    check('oracle holds no admin or pauser role', !(await registry.hasRole(ADMIN, oracle)) && !(await registry.hasRole(PAUSER, oracle)) && !(await escrow.hasRole(ADMIN, oracle)) && !(await escrow.hasRole(PAUSER, oracle)));
  }
  const relayerRaw = process.env.NEXORA_RELAYER?.trim() || record.relayer;
  if (relayerRaw) {
    const relayer = ethers.getAddress(relayerRaw);
    const roles = await Promise.all([
      registry.hasRole(ADMIN, relayer),
      registry.hasRole(PAUSER, relayer),
      relayer === oracle ? Promise.resolve(false) : registry.hasRole(TRIGGER, relayer),
      escrow.hasRole(ADMIN, relayer),
      escrow.hasRole(PAUSER, relayer),
    ]);
    check(`relayer ${relayer} holds no role`, !roles.some(Boolean));
    const gas = await ethers.provider.getBalance(relayer);
    check(`relayer has gas (${ethers.formatEther(gas)})`, gas > 0n);
  }
  const oracleGas = await ethers.provider.getBalance(oracle);
  check(`oracle has gas (${ethers.formatEther(oracleGas)})`, oracleGas > 0n);

  const domain = await escrow.eip712Domain();
  check(
    'EIP-712 domain matches the record',
    domain.name === record.eip712.name &&
      domain.version === record.eip712.version &&
      Number(domain.chainId) === record.eip712.chainId &&
      domain.verifyingContract === record.eip712.verifyingContract,
  );

  if (MockERC20) {
    const token = await ethers.getContractAt('MockERC20', MockERC20);
    const owner = await token.owner();
    console.log(`Test token ${await token.symbol()} (${await token.decimals()} decimals) at ${MockERC20}, owner ${owner}`);
    if (record.chainId !== 31337) check('test token is not owned by the admin (faucet key stays separate)', owner !== record.admin);
  }

  // ─── Optional: on-chain history of given commitments ──────────────────
  const ids = (process.env.NEXORA_INSPECT_COMMITMENTS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const raw of ids) {
    const id = BigInt(raw);
    const c = await registry.getCommitment(id);
    const account = await escrow.accountOf(id);
    console.log(`\nCommitment #${id}: status ${STATUS[Number(c.status)] ?? c.status}, amount ${c.amount}, token ${c.token}, recipient ${c.recipient}`);
    const held = await escrow.heldBalance(id);
    console.log(`  escrow: deposited ${account.deposited}, released ${account.released}, refunded ${account.refunded}, held ${held}`);
    const balanced = account.deposited === account.released + account.refunded + held;
    console.log(`  invariant deposited = released + refunded + held: ${balanced ? 'holds' : 'BROKEN'}`);
    const milestones = await registry.milestonesOf(id);
    for (const [i, m] of milestones.entries()) {
      const [released, refunded, refundable] = await escrow.milestoneAccountOf(id, i);
      console.log(
        `  milestone ${i}: ${MILESTONE_STATUS[Number(m.status)] ?? m.status}, amount ${m.amount}, ${m.requiredApprovals} approval(s), ` +
          `expires ${m.expiresAt === 0n ? '-' : new Date(Number(m.expiresAt) * 1000).toISOString()}, ` +
          `released ${released}, refunded ${refunded}, refundable ${refundable}`,
      );
    }
    const topic = ethers.zeroPadValue(ethers.toBeHex(id), 32);
    const logs = [];
    // Many RPCs cap eth_getLogs ranges; page through from the start block.
    const step = 2000;
    for (let from = record.startBlock; from <= head; from += step) {
      const to = Math.min(head, from + step - 1);
      for (const contract of [registry, escrow]) {
        logs.push(...(await ethers.provider.getLogs({ address: await contract.getAddress(), fromBlock: from, toBlock: to, topics: [null, topic] })));
      }
    }
    logs.sort((a, b) => a.blockNumber - b.blockNumber || a.index - b.index);
    for (const log of logs) {
      const parsed = registry.interface.parseLog(log) ?? escrow.interface.parseLog(log);
      const final = finalized ? (log.blockNumber <= finalized.number ? 'finalized' : 'not yet finalized') : '';
      console.log(`  block ${log.blockNumber} ${parsed?.name ?? 'unknown'} tx ${log.transactionHash} ${final}`);
    }
  }

  const hashes = (process.env.NEXORA_INSPECT_TX ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const hash of hashes) {
    const receipt = await ethers.provider.getTransactionReceipt(hash);
    if (!receipt) {
      check(`tx ${hash} has a receipt`, false);
      continue;
    }
    console.log(`\nTx ${hash}: status ${receipt.status}, block ${receipt.blockNumber}, from ${receipt.from}, to ${receipt.to}`);
    for (const log of receipt.logs) {
      const known = [CommitmentRegistry, EscrowManager].includes(ethers.getAddress(log.address));
      const parsed = known ? (registry.interface.parseLog(log) ?? escrow.interface.parseLog(log)) : null;
      if (parsed) console.log(`  ${parsed.name}(${parsed.args.map((a: unknown) => String(a)).join(', ')})`);
    }
  }

  report();
  console.log(`\nBackend settings for this deployment (no secrets):
  CHAIN_ID=${record.chainId}
  COMMITMENT_REGISTRY_ADDRESS=${CommitmentRegistry}
  ESCROW_MANAGER_ADDRESS=${EscrowManager}${MockERC20 ? `\n  TEST_TOKEN_ADDRESS=${MockERC20}` : ''}
  CHAIN_START_BLOCK=${record.startBlock}`);
} catch (error) {
  const e = error as { shortMessage?: string; message?: string };
  check('verification completed', false, e.shortMessage ?? e.message ?? String(error));
  report();
} finally {
  await connection.close();
}

function report() {
  console.log('');
  for (const [label, ok, detail] of results) console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
  const failed = results.filter(([, ok]) => !ok).length;
  console.log(failed ? `\n${failed} check(s) failed.` : `\nAll ${results.length} checks passed.`);
  if (failed) process.exitCode = 1;
}

