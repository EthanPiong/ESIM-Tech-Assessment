import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SyncJobScheduler } from '../../common/jobs/sync-job-scheduler.js';
import type { Env } from '../../config/env.schema.js';
import { EsimSyncService } from './esim-sync.service.js';

/** Every ESIM_SYNC_INTERVAL_SECONDS; `npm run sweep` runs one round by hand */
@Injectable()
export class EsimSyncJob implements OnApplicationBootstrap {
  constructor(
    private readonly scheduler: SyncJobScheduler,
    private readonly sync: EsimSyncService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onApplicationBootstrap(): void {
    const seconds = this.config.get('ESIM_SYNC_INTERVAL_SECONDS', {
      infer: true,
    });
    this.scheduler.schedule('esim-sync', seconds * 1000, () =>
      this.sync.sweep(),
    );
  }
}
