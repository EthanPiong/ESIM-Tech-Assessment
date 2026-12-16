import { Module } from '@nestjs/common';
import { BackgroundModule } from '../../common/background/background.module.js';
import { JobsModule } from '../../common/jobs/jobs.module.js';
import { LoggerModule } from '../../common/logger/logger.module.js';
import { ChannelsModule } from '../channels/channels.module.js';
import { OrdersModule } from '../orders/orders.module.js';
import { RefundsModule } from '../refunds/refunds.module.js';
import { ChannelEventService } from './channel-event.service.js';
import { ChannelPollJob } from './channel-poll.job.js';
import { ChannelPollService } from './channel-poll.service.js';
import { ChannelPushService } from './channel-push.service.js';

/**
 * Everything a channel sends us: pushes (received by
 * webhooks/channels/channel-webhook.controller.ts) and the poll that fetches missed ones. Each
 * event is read in full through the channel's adapter, then handed to the
 * module that owns it: orders to OrdersModule, refunds to RefundsModule.
 */
@Module({
  imports: [
    LoggerModule,
    BackgroundModule,
    JobsModule,
    ChannelsModule,
    OrdersModule,
    RefundsModule,
  ],
  providers: [
    ChannelEventService,
    ChannelPushService,
    ChannelPollService,
    ChannelPollJob,
  ],
  exports: [ChannelPollService, ChannelPushService],
})
export class ChannelEventsModule {}
