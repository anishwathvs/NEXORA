import { Injectable, Logger } from '@nestjs/common';
import { Interface, type Log, type LogDescription } from 'ethers';
import type { ProcessedLogOutcome } from '../../generated/prisma/client.js';
import { AuditService } from '../../common/audit/audit.service.js';
import { isUniqueViolation } from '../../common/http/prisma-exception.filter.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { EscrowService } from '../escrow/escrow.service.js';
import { ChainClientService } from './chain-client.service.js';
import {
  ChainEventHandlersService,
  type HandlerResult,
} from './chain-event-handlers.service.js';
import { lower } from './chain-ids.js';
import {
  CommitmentRegistryAbi,
  EscrowManagerAbi,
} from './contracts/abi.generated.js';

export interface PollResult {
  fromBlock: number;
  toBlock: number;
  safeBlock: number;
  logs: number;
  applied: number;
  ignored: number;
  rejected: number;
  duplicates: number;
}

/** A transient condition (missing receipt, reorg in progress): retry later. */
class RetryLaterError extends Error {}

/**
 * Reads CommitmentRegistry and EscrowManager logs from final blocks only and
 * applies them once.
 *
 * For every log: the chain id was verified for this poll, the log comes from
 * one of the two configured addresses, it decodes against the exported ABI,
 * its transaction receipt succeeded and is in the same block, and it has not
 * been processed before (unique chainId + txHash + logIndex). Unexpected
 * errors stop the poll without advancing the cursor, so nothing is skipped.
 */
@Injectable()
export class ChainListenerService {
  private readonly logger = new Logger(ChainListenerService.name);
  private readonly registryIface = new Interface(CommitmentRegistryAbi);
  private readonly escrowIface = new Interface(EscrowManagerAbi);
  private running = false;

  constructor(
    private readonly chain: ChainClientService,
    private readonly prisma: PrismaService,
    private readonly handlers: ChainEventHandlersService,
    private readonly escrow: EscrowService,
    private readonly audit: AuditService,
  ) {}

  get cursorKey() {
    return `logs:${this.chain.chainId}`;
  }

  async cursor(): Promise<number> {
    const state = await this.prisma.client.chainSyncState.findUnique({
      where: { key: this.cursorKey },
    });
    return state
      ? Number(state.lastProcessedBlock)
      : this.chain.settings.startBlock - 1;
  }

  /** One listener pass. Returns null when another pass is running. */
  async poll(): Promise<PollResult | null> {
    if (this.running) return null;
    this.running = true;
    try {
      await this.chain.ensureHealthy();
      const safeBlock = await this.chain.safeBlockNumber();
      const cursor = await this.cursor();
      const result: PollResult = {
        fromBlock: cursor + 1,
        toBlock: cursor,
        safeBlock,
        logs: 0,
        applied: 0,
        ignored: 0,
        rejected: 0,
        duplicates: 0,
      };
      const range = this.chain.settings.logBlockRange;
      for (let from = cursor + 1; from <= safeBlock; from += range) {
        const to = Math.min(from + range - 1, safeBlock);
        const logs = await this.chain.withTimeout(
          this.chain.provider.getLogs({
            address: [this.chain.registryAddress, this.chain.escrowAddress],
            fromBlock: from,
            toBlock: to,
          }),
        );
        logs.sort((a, b) => a.blockNumber - b.blockNumber || a.index - b.index);
        for (const log of logs) {
          const outcome = await this.processLog(log, safeBlock);
          result.logs += 1;
          if (outcome === 'DUPLICATE') result.duplicates += 1;
          else if (outcome === 'APPLIED') result.applied += 1;
          else if (outcome === 'IGNORED') result.ignored += 1;
          else result.rejected += 1;
        }
        await this.advance(to);
        result.toBlock = to;
      }
      await this.reconcileApiDeposits(safeBlock);
      if (result.logs > 0)
        this.logger.log(
          `Blocks ${result.fromBlock}-${result.toBlock}: ${result.applied} applied, ${result.ignored} ignored, ${result.rejected} rejected, ${result.duplicates} duplicate`,
        );
      return result;
    } finally {
      this.running = false;
    }
  }

  /**
   * Verifies and applies one log. Exposed for tests: feeding a log that is
   * not final, from another contract or already processed must change nothing.
   */
  async processLog(
    log: Log,
    safeBlock: number,
  ): Promise<ProcessedLogOutcome | 'DUPLICATE' | 'NOT_FINAL'> {
    const chainId = this.chain.chainId;
    const txHash = lower(log.transactionHash);
    const logIndex = log.index;
    if (log.removed)
      throw new RetryLaterError(
        `Log ${txHash}:${logIndex} was removed (reorg)`,
      );
    if (log.blockNumber > safeBlock) return 'NOT_FINAL';

    const seen = await this.prisma.client.processedLog.findUnique({
      where: { chainId_txHash_logIndex: { chainId, txHash, logIndex } },
      select: { id: true },
    });
    if (seen) return 'DUPLICATE';

    const address = lower(log.address);
    const iface =
      address === this.chain.registryAddress
        ? this.registryIface
        : address === this.chain.escrowAddress
          ? this.escrowIface
          : null;
    const base = {
      chainId,
      txHash,
      logIndex,
      blockNumber: BigInt(log.blockNumber),
      blockHash: lower(log.blockHash),
      address,
    };
    if (!iface) {
      return this.record(
        { ...base, eventName: 'unknown' },
        {
          outcome: 'REJECTED',
          detail: `Log from unexpected contract ${address}`,
        },
      );
    }
    let event: LogDescription | null = null;
    try {
      event = iface.parseLog({ topics: [...log.topics], data: log.data });
    } catch {
      event = null;
    }
    if (!event) {
      return this.record(
        { ...base, eventName: 'unknown' },
        {
          outcome: 'REJECTED',
          detail: 'Log does not decode against the contract ABI',
        },
      );
    }

    // The receipt must exist, have succeeded, and contain this exact log in
    // the same block. A mismatch means a reorg or a misbehaving RPC: retry.
    const receipt = await this.chain.withTimeout(
      this.chain.provider.getTransactionReceipt(txHash),
    );
    if (!receipt) throw new RetryLaterError(`No receipt for ${txHash}`);
    if (
      lower(receipt.blockHash) !== base.blockHash ||
      receipt.blockNumber !== log.blockNumber
    )
      throw new RetryLaterError(
        `Receipt for ${txHash} is in another block (reorg?)`,
      );
    const inReceipt = receipt.logs.find((l) => l.index === logIndex);
    if (
      !inReceipt ||
      lower(inReceipt.address) !== address ||
      inReceipt.data !== log.data ||
      inReceipt.topics.join() !== log.topics.join()
    )
      throw new RetryLaterError(
        `Log ${txHash}:${logIndex} is not in its receipt`,
      );
    if (receipt.status !== 1) {
      return this.record(
        { ...base, eventName: event.name },
        {
          outcome: 'REJECTED',
          detail: 'Transaction did not succeed',
        },
      );
    }

    const result = await this.handlers.handle({
      log,
      event,
      receipt,
      txHash,
      logIndex,
      blockNumber: log.blockNumber,
      parse: (other: Log) => {
        const otherIface =
          lower(other.address) === this.chain.registryAddress
            ? this.registryIface
            : lower(other.address) === this.chain.escrowAddress
              ? this.escrowIface
              : null;
        try {
          return (
            otherIface?.parseLog({
              topics: [...other.topics],
              data: other.data,
            }) ?? null
          );
        } catch {
          return null;
        }
      },
    });
    return this.record({ ...base, eventName: event.name }, result);
  }

  private async record(
    data: {
      chainId: number;
      txHash: string;
      logIndex: number;
      blockNumber: bigint;
      blockHash: string;
      address: string;
      eventName: string;
    },
    result: HandlerResult,
  ): Promise<ProcessedLogOutcome | 'DUPLICATE'> {
    try {
      await this.prisma.client.$transaction(async (tx) => {
        const processed = await tx.processedLog.create({
          data: {
            ...data,
            outcome: result.outcome,
            detail: result.detail?.slice(0, 1000),
            commitmentId: result.commitmentId ?? null,
          },
        });
        await this.audit.record(tx, {
          actorId: null,
          action: `chain.log_${result.outcome.toLowerCase()}`,
          entityType: 'ProcessedLog',
          entityId: processed.id,
          metadata: {
            eventName: data.eventName,
            txHash: data.txHash,
            logIndex: data.logIndex,
            blockNumber: data.blockNumber.toString(),
            commitmentId: result.commitmentId ?? null,
            detail: result.detail?.slice(0, 500) ?? null,
          },
        });
      });
    } catch (error) {
      // Another listener recorded it first; its handlers were idempotent.
      if (isUniqueViolation(error)) return 'DUPLICATE';
      throw error;
    }
    if (result.outcome === 'REJECTED')
      this.logger.warn(
        `Rejected ${data.eventName} ${data.txHash}:${data.logIndex}: ${result.detail}`,
      );
    return result.outcome;
  }

  private async advance(block: number) {
    await this.prisma.client.chainSyncState.upsert({
      where: { key: this.cursorKey },
      create: {
        key: this.cursorKey,
        chainId: this.chain.chainId,
        lastProcessedBlock: BigInt(block),
      },
      update: { lastProcessedBlock: BigInt(block) },
    });
  }

  /**
   * API-recorded deposits whose transaction is final but emitted no matching
   * Deposited log (reverted, wrong contract, or an unrelated hash) become
   * FAILED; they never count towards funding.
   */
  private async reconcileApiDeposits(safeBlock: number) {
    const pending = await this.prisma.client.escrowRecord.findMany({
      where: {
        type: 'DEPOSIT',
        status: 'PENDING_CONFIRMATION',
        chainId: this.chain.chainId,
        txHash: { not: null },
      },
      take: 50,
      orderBy: { createdAt: 'asc' },
    });
    for (const record of pending) {
      const receipt = await this.chain.withTimeout(
        this.chain.provider.getTransactionReceipt(record.txHash!),
      );
      if (!receipt) {
        // Unknown to the node: fail it only after a grace period.
        if (Date.now() - record.createdAt.getTime() > 60 * 60_000) {
          await this.escrow.failRecord(
            this.prisma.client,
            record.id,
            'Transaction not found on-chain within an hour',
          );
        }
        continue;
      }
      if (receipt.blockNumber > safeBlock) continue;
      const deposits = receipt.logs.filter((l) => {
        if (lower(l.address) !== this.chain.escrowAddress) return false;
        try {
          return (
            this.escrowIface.parseLog({ topics: [...l.topics], data: l.data })
              ?.name === 'Deposited'
          );
        } catch {
          return false;
        }
      });
      if (receipt.status !== 1 || deposits.length === 0) {
        await this.escrow.failRecord(
          this.prisma.client,
          record.id,
          receipt.status !== 1
            ? 'Transaction reverted'
            : 'Transaction contains no EscrowManager deposit',
        );
        continue;
      }
      // Every deposit log of the transaction was handled and none confirmed
      // this record (e.g. it deposited to an unlinked commitment).
      const handled = await this.prisma.client.processedLog.count({
        where: {
          chainId: this.chain.chainId,
          txHash: record.txHash!,
          logIndex: { in: deposits.map((d) => d.index) },
        },
      });
      if (handled === deposits.length) {
        await this.escrow.failRecord(
          this.prisma.client,
          record.id,
          'The transaction deposited to a different or unlinked commitment',
        );
      }
    }
  }
}
