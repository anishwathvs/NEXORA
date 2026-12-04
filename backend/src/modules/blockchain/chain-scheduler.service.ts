import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ChainClientService } from './chain-client.service.js';
import { ChainListenerService } from './chain-listener.service.js';
import { ChainRelayerService } from './chain-relayer.service.js';

/**
 * Runs the listener, then the relayer, every CHAIN_POLL_INTERVAL_MS while the
 * integration is enabled. A pass never overlaps the previous one. With an
 * interval of 0 nothing is scheduled (tests drive poll() and tick() directly).
 */
@Injectable()
export class ChainSchedulerService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(ChainSchedulerService.name);
  private timer?: NodeJS.Timeout;
  private stopped = false;

  constructor(
    private readonly chain: ChainClientService,
    private readonly listener: ChainListenerService,
    private readonly relayer: ChainRelayerService,
  ) {}

  onApplicationBootstrap() {
    if (!this.chain.enabled) {
      this.logger.log(
        'Blockchain integration disabled (BLOCKCHAIN_ENABLED is not true)',
      );
      return;
    }
    const interval = this.chain.settings.pollIntervalMs;
    void this.chain.verify();
    if (interval === 0) return;
    const loop = async () => {
      if (this.stopped) return;
      try {
        await this.listener.poll();
        await this.relayer.tick();
      } catch (error) {
        this.logger.warn(`Chain pass failed: ${this.chain.describe(error)}`);
      }
      if (!this.stopped) this.timer = setTimeout(() => void loop(), interval);
    };
    this.timer = setTimeout(() => void loop(), 1000);
  }

  onApplicationShutdown() {
    this.stopped = true;
    clearTimeout(this.timer);
  }
}
