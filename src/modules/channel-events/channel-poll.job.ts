import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SyncJobScheduler } from '../../common/jobs/sync-job-scheduler.js';
import type { Env } from '../../config/env.schema.js';
import { ChannelPollService } from './channel-poll.service.js';

/** Every CHANNEL_POLL_INTERVAL_MINUTES; `npm run poll` runs one round */
@Injectable()
export class ChannelPollJob implements OnApplicationBootstrap {
  constructor(
    private readonly scheduler: SyncJobScheduler,
    private readonly poll: ChannelPollService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onApplicationBootstrap(): void {
    const minutes = this.config.get('CHANNEL_POLL_INTERVAL_MINUTES', {
      infer: true,
    });
    this.scheduler.schedule('channel-poll', minutes * 60_000, () =>
      this.poll.pollAll(),
    );
  }
}
