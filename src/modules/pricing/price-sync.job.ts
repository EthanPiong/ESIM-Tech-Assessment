import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SyncJobScheduler } from '../../common/jobs/sync-job-scheduler.js';
import type { Env } from '../../config/env.schema.js';
import { PriceSyncService } from './price-sync.service.js';

/** Every PRICE_SYNC_INTERVAL_SECONDS: pushes the prices not on the channel yet */
@Injectable()
export class PriceSyncJob implements OnApplicationBootstrap {
  constructor(
    private readonly scheduler: SyncJobScheduler,
    private readonly sync: PriceSyncService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onApplicationBootstrap(): void {
    const seconds = this.config.get('PRICE_SYNC_INTERVAL_SECONDS', {
      infer: true,
    });
    this.scheduler.schedule('price-sync', seconds * 1000, () =>
      this.sync.syncRound(),
    );
  }
}
