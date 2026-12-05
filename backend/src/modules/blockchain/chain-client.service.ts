import {
  Injectable,
  Logger,
  OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  Contract,
  JsonRpcProvider,
  Network,
  Wallet,
  ZeroHash,
  keccak256,
  type BlockTag,
} from 'ethers';
import type {
  ChainSettings,
  EnvironmentVariables,
} from '../../config/env.validation.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  CommitmentRegistryAbi,
  EscrowManagerAbi,
  MockERC20Abi,
} from './contracts/abi.generated.js';

export interface ChainHealth {
  enabled: boolean;
  healthy: boolean;
  chainId: number;
  /** Chain id reported by the RPC endpoint (null when unreachable). */
  rpcChainId: number | null;
  checkedAt: string | null;
  problems: string[];
  /** Which of the backend's own keys are configured (never the keys). */
  signers: {
    oracle: string | null;
    relayer: string | null;
    faucet: string | null;
  };
}

/** The chain is disabled, unreachable or failed its checks (HTTP 503). */
export class ChainUnavailableError extends ServiceUnavailableException {}

const READ_TIMEOUT_MS = 15_000;

/**
 * Provider, contract bindings and signers for the configured chain.
 *
 * Nothing is read or sent until `verify()` has confirmed, against the RPC
 * endpoint, that it serves CHAIN_ID, that contract code exists at the
 * configured addresses, that the registry and escrow are bound to each other,
 * and that the addresses match the deployment recorded on first use.
 */
@Injectable()
export class ChainClientService implements OnModuleDestroy {
  private readonly logger = new Logger(ChainClientService.name);
  readonly settings: ChainSettings;
  private providerInstance?: JsonRpcProvider;
  private health: ChainHealth;
  private verifiedAt = 0;
  private readonly decimalsCache = new Map<string, number>();

  constructor(
    config: ConfigService<EnvironmentVariables, true>,
    private readonly prisma: PrismaService,
  ) {
    this.settings = config.get('CHAIN', { infer: true });
    this.health = {
      enabled: this.settings.enabled,
      healthy: false,
      chainId: this.settings.chainId,
      rpcChainId: null,
      checkedAt: null,
      problems: this.settings.enabled
        ? ['Not verified yet']
        : [
            'Blockchain integration is disabled (BLOCKCHAIN_ENABLED is not true)',
          ],
      signers: {
        oracle: this.addressOf(this.settings.oraclePrivateKey),
        relayer: this.addressOf(this.settings.relayerPrivateKey),
        faucet: this.addressOf(this.settings.faucetPrivateKey),
      },
    };
  }

  get enabled(): boolean {
    return this.settings.enabled;
  }

  get chainId(): number {
    return this.settings.chainId;
  }

  get registryAddress(): string {
    return this.required(this.settings.registryAddress);
  }

  get escrowAddress(): string {
    return this.required(this.settings.escrowAddress);
  }

  get provider(): JsonRpcProvider {
    if (!this.enabled || !this.settings.rpcUrl)
      throw new ChainUnavailableError('Blockchain integration is disabled');
    this.providerInstance ??= new JsonRpcProvider(
      this.settings.rpcUrl,
      // Static network: ethers does not probe in the background; the chain
      // id is checked explicitly by verify() and before every poll.
      Network.from(this.settings.chainId),
      // No response cache: back-to-back sends must see fresh nonces, and
      // finality checks must see the current head.
      { staticNetwork: true, pollingInterval: 1000, cacheTimeout: -1 },
    );
    return this.providerInstance;
  }

  registry(runner: JsonRpcProvider | Wallet = this.provider): Contract {
    return new Contract(this.registryAddress, CommitmentRegistryAbi, runner);
  }

  escrow(runner: JsonRpcProvider | Wallet = this.provider): Contract {
    return new Contract(this.escrowAddress, EscrowManagerAbi, runner);
  }

  token(address: string, runner: JsonRpcProvider | Wallet = this.provider) {
    return new Contract(address, MockERC20Abi, runner);
  }

  /** TRIGGER_ROLE signer. Null when ORACLE_PRIVATE_KEY is not set. */
  oracleSigner(): Wallet | null {
    return this.signer(this.settings.oraclePrivateKey);
  }

  /** Authority-free signer for releases and chain-reaction triggers. */
  relayerSigner(): Wallet | null {
    return this.signer(this.settings.relayerPrivateKey);
  }

  faucetSigner(): Wallet | null {
    return this.signer(this.settings.faucetPrivateKey);
  }

  getHealth(): ChainHealth {
    return { ...this.health, problems: [...this.health.problems] };
  }

  /** Re-verifies at most every 5 minutes; always re-checks the chain id. */
  async ensureHealthy(): Promise<void> {
    if (!this.enabled) throw new ChainUnavailableError(this.health.problems[0]);
    if (this.health.healthy && Date.now() - this.verifiedAt < 5 * 60_000) {
      const rpcChainId = await this.rpcChainId();
      if (rpcChainId !== this.chainId) {
        this.health = {
          ...this.health,
          healthy: false,
          rpcChainId,
          checkedAt: new Date().toISOString(),
          problems: [
            `RPC endpoint now reports chain id ${rpcChainId}, expected ${this.chainId}`,
          ],
        };
        throw new ChainUnavailableError(this.health.problems[0]);
      }
      return;
    }
    const health = await this.verify();
    if (!health.healthy)
      throw new ChainUnavailableError(health.problems.join('; '));
  }

  /**
   * Checks network identity, contract code, bindings, roles and the recorded
   * deployment. Never throws: problems are reported in the returned health.
   */
  async verify(): Promise<ChainHealth> {
    const problems: string[] = [];
    let rpcChainId: number | null = null;
    if (!this.enabled) return this.getHealth();
    try {
      rpcChainId = await this.rpcChainId();
      if (rpcChainId !== this.chainId) {
        problems.push(
          `RPC endpoint serves chain id ${rpcChainId}, expected CHAIN_ID ${this.chainId}`,
        );
      } else {
        await this.verifyContracts(problems);
      }
    } catch (error) {
      problems.push(`RPC endpoint unreachable: ${this.describe(error)}`);
    }
    this.health = {
      ...this.health,
      healthy: problems.length === 0,
      rpcChainId,
      checkedAt: new Date().toISOString(),
      problems,
    };
    if (problems.length === 0) {
      this.verifiedAt = Date.now();
      this.logger.log(
        `Chain ${this.chainId} verified: registry ${this.registryAddress}, escrow ${this.escrowAddress}`,
      );
    } else {
      this.logger.warn(`Chain verification failed: ${problems.join('; ')}`);
    }
    return this.getHealth();
  }

  /** Highest block the listener may process under the finality policy. */
  async safeBlockNumber(): Promise<number> {
    const { finality } = this.settings;
    if (finality === 'finalized') {
      const block = await this.withTimeout(this.provider.getBlock('finalized'));
      if (!block)
        throw new ChainUnavailableError('No finalized block reported');
      return block.number;
    }
    const latest = await this.withTimeout(this.provider.getBlockNumber());
    return latest - (finality - 1);
  }

  async tokenDecimals(address: string): Promise<number> {
    const key = address.toLowerCase();
    const cached = this.decimalsCache.get(key);
    if (cached !== undefined) return cached;
    const decimals = Number(
      await this.withTimeout(this.token(key).getFunction('decimals')()),
    );
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36)
      throw new Error(`Token ${key} reports invalid decimals ${decimals}`);
    this.decimalsCache.set(key, decimals);
    return decimals;
  }

  withTimeout<T>(promise: Promise<T>, ms = READ_TIMEOUT_MS): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    return Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new ChainUnavailableError(`RPC call timed out after ${ms} ms`),
            ),
          ms,
        );
      }),
    ]).finally(() => clearTimeout(timer));
  }

  /**
   * A short, loggable description of a chain error. Errors from the RPC
   * client can quote the endpoint URL, which for hosted providers carries the
   * API key: the private RPC URL is replaced before the text reaches logs,
   * the database or API responses.
   */
  describe(error: unknown): string {
    let text: string;
    if (error && typeof error === 'object') {
      const e = error as {
        shortMessage?: string;
        reason?: string;
        message?: string;
      };
      text = e.shortMessage ?? e.reason ?? e.message ?? JSON.stringify(error);
    } else {
      text = String(error);
    }
    return redactRpcUrl(text, this.settings.rpcUrl).slice(0, 300);
  }

  onModuleDestroy() {
    this.providerInstance?.destroy();
  }

  // ─── internals ──────────────────────────────────────────────────────────

  private async rpcChainId(): Promise<number> {
    const hex = await this.withTimeout(
      this.provider.send('eth_chainId', []) as Promise<string>,
    );
    return Number(BigInt(hex));
  }

  private async verifyContracts(problems: string[]) {
    const provider = this.provider;
    const contracts: [string, string][] = [
      ['CommitmentRegistry', this.registryAddress],
      ['EscrowManager', this.escrowAddress],
    ];
    if (this.settings.testTokenAddress)
      contracts.push(['MockERC20', this.settings.testTokenAddress]);

    const codeHashes = new Map<string, string>();
    for (const [name, address] of contracts) {
      const code = await this.withTimeout(provider.getCode(address));
      if (!code || code === '0x') {
        problems.push(`No contract code for ${name} at ${address}`);
      } else {
        codeHashes.set(name, keccak256(code));
      }
    }
    if (problems.length > 0) return;

    const registry = this.registry();
    const escrow = this.escrow();
    const boundEscrow = String(
      await this.withTimeout(registry.getFunction('escrowManager')()),
    ).toLowerCase();
    if (boundEscrow !== this.escrowAddress)
      problems.push(
        `CommitmentRegistry is bound to escrow ${boundEscrow}, not ESCROW_MANAGER_ADDRESS`,
      );
    const escrowRegistry = String(
      await this.withTimeout(escrow.getFunction('registry')()),
    ).toLowerCase();
    if (escrowRegistry !== this.registryAddress)
      problems.push(
        `EscrowManager points at registry ${escrowRegistry}, not COMMITMENT_REGISTRY_ADDRESS`,
      );

    const oracle = this.health.signers.oracle;
    if (oracle) {
      const role = (await registry.getFunction('TRIGGER_ROLE')()) as string;
      if (!(await registry.getFunction('hasRole')(role, oracle)))
        problems.push(`Oracle ${oracle} does not hold TRIGGER_ROLE`);
      if (await registry.getFunction('hasRole')(ZeroHash, oracle))
        problems.push(
          `Oracle ${oracle} holds the registry admin role; use a key with TRIGGER_ROLE only`,
        );
    }
    const relayer = this.health.signers.relayer;
    if (relayer) {
      for (const [name, contract] of [
        ['registry', registry],
        ['escrow', escrow],
      ] as const) {
        if (await contract.getFunction('hasRole')(ZeroHash, relayer))
          problems.push(
            `Relayer ${relayer} holds the ${name} admin role; the relayer key must hold no roles`,
          );
      }
    }
    const faucet = this.health.signers.faucet;
    if (faucet && this.settings.testTokenAddress) {
      const owner = String(
        await this.token(this.settings.testTokenAddress).getFunction('owner')(),
      ).toLowerCase();
      if (owner !== faucet)
        problems.push(
          `Faucet key ${faucet} is not the test token owner (${owner})`,
        );
    }
    if (problems.length > 0) return;

    await this.recordDeployments(
      contracts.map(([name, address]) => ({
        name,
        address,
        codeHash: codeHashes.get(name)!,
      })),
      problems,
    );
  }

  /**
   * Stores the verified addresses on first use. A later start with different
   * addresses or bytecode for the same chain is refused: the processed-log
   * history in the database belongs to the recorded deployment.
   */
  private async recordDeployments(
    contracts: { name: string; address: string; codeHash: string }[],
    problems: string[],
  ) {
    const db = this.prisma.client;
    for (const c of contracts) {
      const existing = await db.contractDeployment.findUnique({
        where: { chainId_name: { chainId: this.chainId, name: c.name } },
      });
      if (!existing) {
        await db.contractDeployment
          .create({
            data: {
              chainId: this.chainId,
              name: c.name,
              address: c.address,
              codeHash: c.codeHash,
              startBlock: BigInt(this.settings.startBlock),
              verifiedAt: new Date(),
            },
          })
          .catch(() => undefined); // concurrent first start: re-read below
        continue;
      }
      if (existing.address !== c.address) {
        if (c.name === 'MockERC20') {
          // The test token can be replaced without affecting escrow history.
          await db.contractDeployment.update({
            where: { id: existing.id },
            data: {
              address: c.address,
              codeHash: c.codeHash,
              verifiedAt: new Date(),
            },
          });
          continue;
        }
        problems.push(
          `${c.name} address ${c.address} differs from the deployment recorded for chain ${this.chainId} (${existing.address}). ` +
            'Use a fresh database for a new deployment.',
        );
      } else if (existing.codeHash !== c.codeHash) {
        problems.push(
          `${c.name} bytecode at ${c.address} changed since it was recorded`,
        );
      } else {
        await db.contractDeployment.update({
          where: { id: existing.id },
          data: { verifiedAt: new Date() },
        });
      }
    }
  }

  private signer(key?: string): Wallet | null {
    return key ? new Wallet(key, this.provider) : null;
  }

  private addressOf(key?: string): string | null {
    return key ? new Wallet(key).address.toLowerCase() : null;
  }

  private required(value?: string): string {
    if (!value)
      throw new ChainUnavailableError('Contract address not configured');
    return value;
  }

  /** For read calls at a specific block. */
  static at(blockNumber: number): { blockTag: BlockTag } {
    return { blockTag: blockNumber };
  }
}

/** Replaces every occurrence of the private RPC URL (and its host + path) in `text`. */
export function redactRpcUrl(text: string, rpcUrl: string | undefined): string {
  if (!rpcUrl) return text;
  const variants = new Set([rpcUrl, rpcUrl.replace(/\/+$/, '')]);
  try {
    const u = new URL(rpcUrl);
    variants.add(`${u.host}${u.pathname}`.replace(/\/+$/, ''));
    if (u.pathname.length > 1) variants.add(u.pathname.replace(/\/+$/, ''));
  } catch {
    // Not a URL: only the literal value is redacted.
  }
  let out = text;
  for (const v of [...variants].filter((x) => x.length >= 8).sort((a, b) => b.length - a.length))
    out = out.split(v).join('[CHAIN_RPC_URL]');
  return out;
}
