import { spawn, type ChildProcess } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  Contract,
  ContractFactory,
  HDNodeWallet,
  JsonRpcProvider,
  Mnemonic,
  NonceManager,
  type InterfaceAbi,
} from 'ethers';

/**
 * A real local chain for the blockchain integration suites: a Hardhat node
 * process and the NEXORA contracts deployed from the Hardhat build artifacts
 * (blockchain/artifacts). No mocked chain events.
 */

const BLOCKCHAIN_DIR = path.resolve(
  import.meta.dirname,
  '..',
  '..',
  'blockchain',
);
// Hardhat's public development mnemonic: these keys hold only local test ETH.
const MNEMONIC = Mnemonic.fromPhrase(
  'test test test test test test test test test test test junk',
);

export function account(index: number, provider: JsonRpcProvider) {
  return HDNodeWallet.fromMnemonic(MNEMONIC, `m/44'/60'/0'/0/${index}`).connect(
    provider,
  );
}

export interface LocalChain {
  url: string;
  provider: JsonRpcProvider;
  stop(): Promise<void>;
  mine(blocks?: number): Promise<void>;
  increaseTime(seconds: number): Promise<void>;
}

export async function startHardhatNode(port: number): Promise<LocalChain> {
  const child: ChildProcess = spawn(
    'npx',
    ['hardhat', 'node', '--port', String(port)],
    {
      cwd: BLOCKCHAIN_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    },
  );
  let output = '';
  child.stdout?.on('data', (d: Buffer) => (output += d.toString()));
  child.stderr?.on('data', (d: Buffer) => (output += d.toString()));
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'eth_chainId',
          params: [],
        }),
      });
      if (res.ok) break;
    } catch {
      // not up yet
    }
    if (Date.now() > deadline || child.exitCode !== null)
      throw new Error(`Hardhat node did not start:\n${output.slice(-2000)}`);
    await new Promise((r) => setTimeout(r, 250));
  }
  const provider = new JsonRpcProvider(url, 31337, {
    staticNetwork: true,
    pollingInterval: 100,
    cacheTimeout: -1,
  });
  return {
    url,
    provider,
    async stop() {
      provider.destroy();
      if (child.pid && child.exitCode === null) {
        process.kill(-child.pid, 'SIGTERM');
        await new Promise((r) => child.once('exit', r));
      }
    },
    async mine(blocks = 1) {
      await provider.send('hardhat_mine', [`0x${blocks.toString(16)}`]);
    },
    async increaseTime(seconds: number) {
      await provider.send('evm_increaseTime', [seconds]);
      await provider.send('evm_mine', []);
    },
  };
}

async function artifact(
  name: string,
): Promise<{ abi: InterfaceAbi; bytecode: string }> {
  const file = path.join(
    BLOCKCHAIN_DIR,
    'artifacts',
    'contracts',
    `${name}.sol`,
    `${name}.json`,
  );
  return JSON.parse(await readFile(file, 'utf8')) as {
    abi: InterfaceAbi;
    bytecode: string;
  };
}

export interface Deployment {
  registry: Contract;
  escrow: Contract;
  token: Contract;
  deploymentBlock: number;
}

/** Deploys like scripts/deploy.ts: bind the escrow, grant TRIGGER_ROLE to the oracle. */
export async function deployNexora(
  chain: LocalChain,
  admin: HDNodeWallet,
  oracle: string,
): Promise<Deployment> {
  const signer = new NonceManager(admin);
  const deploy = async (name: string, args: unknown[]) => {
    const { abi, bytecode } = await artifact(name);
    const contract = await new ContractFactory(abi, bytecode, signer).deploy(
      ...args,
    );
    await contract.waitForDeployment();
    return new Contract(await contract.getAddress(), abi, signer);
  };
  const deploymentBlock = await chain.provider.getBlockNumber();
  const registry = await deploy('CommitmentRegistry', [admin.address]);
  const escrow = await deploy('EscrowManager', [
    admin.address,
    await registry.getAddress(),
  ]);
  await (
    await registry.getFunction('bindEscrowManager')(await escrow.getAddress())
  ).wait();
  const role = await registry.getFunction('TRIGGER_ROLE')();
  await (await registry.getFunction('grantRole')(role, oracle)).wait();
  const token = await deploy('MockERC20', [
    'NEXORA Test USD',
    'tUSD',
    6,
    1_000_000n * 10n ** 6n,
    admin.address,
  ]);
  return { registry, escrow, token, deploymentBlock };
}

/** Same contract, different signer. */
export function as(contract: Contract, signer: HDNodeWallet): Contract {
  return contract.connect(signer) as Contract;
}
