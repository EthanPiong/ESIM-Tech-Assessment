import { Inject, Injectable } from '@nestjs/common';
import { runWithContext } from '../../common/context/request-context.js';
import { roundStopTime } from '../../common/locks/job-lock.repository.js';
import { AppLogger } from '../../common/logger/app-logger.service.js';
import {
  CHANNEL_REGISTRY,
  type ChannelRegistry,
} from '../channels/interfaces/channel-adapter.interface.js';
import { ChannelEventService } from './channel-event.service.js';
import { type PollReport } from './interfaces/poll-report.interface.js';

/**
 * The fallback for pushes that never arrived, also `npm run poll`.
 * Channels without `fetchMissed` are skipped. A batch is confirmed only when
 * every event in it was stored; otherwise it comes back next round.
 */
@Injectable()
export class ChannelPollService {
  constructor(
    @Inject(CHANNEL_REGISTRY) private readonly channels: ChannelRegistry,
    private readonly events: ChannelEventService,
    private readonly logger: AppLogger,
  ) {}

  async pollAll(): Promise<PollReport[]> {
    const reports: PollReport[] = [];
    const stopAt = roundStopTime();
    for (const adapter of this.channels.values()) {
      if (!adapter.fetchMissed || Date.now() >= stopAt) continue;
      const report: PollReport = {
        channel: adapter.channel,
        events: 0,
        failed: 0,
      };
      try {
        for await (const batch of adapter.fetchMissed()) {
          // Unconfirmed batches come back next round, so stopping loses nothing
          if (Date.now() >= stopAt) {
            this.logger.pino.warn(
              {
                stage: 'POLL',
                channel: adapter.channel,
                events: report.events,
              },
              'poll round out of time; the rest waits for the next round',
            );
            break;
          }
          let batchFailed = 0;
          for (const event of batch.events) {
            report.events++;
            try {
              await runWithContext({ channel: adapter.channel }, () =>
                this.events.handle(adapter.channel, event),
              );
            } catch (error) {
              batchFailed++;
              this.logger.pino.error(
                { err: error, stage: 'POLL', channel: adapter.channel, event },
                'missed event not stored',
              );
            }
          }
          report.failed += batchFailed;
          if (batchFailed === 0) await batch.confirm();
        }
      } catch (error) {
        report.failed++;
        this.logger.pino.error(
          { err: error, stage: 'POLL', channel: adapter.channel },
          'could not fetch missed events',
        );
      }
      reports.push(report);
    }
    return reports;
  }
}
