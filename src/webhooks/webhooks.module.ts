import { Module } from '@nestjs/common';
import { LoggerModule } from '../common/logger/logger.module.js';
import { ChannelEventsModule } from '../modules/channel-events/channel-events.module.js';
import { EsimModule } from '../modules/esim/esim.module.js';
import { ChannelWebhookController } from './channels/channel-webhook.controller.js';
import { ProviderWebhookController } from './provider/provider-webhook.controller.js';

/**
 * The URLs third parties call: our provider and the channels with pushes.
 * Every request is checked by its sender's signature, not the admin key, and
 * the answer format is set by the sender. The controllers only receive; the
 * work is done by the services in modules/.
 */
@Module({
  imports: [LoggerModule, EsimModule, ChannelEventsModule],
  // /webhooks/provider and /webhooks/channels/<name>: separate paths, so a
  // channel name can never clash with the provider's URL.
  controllers: [ProviderWebhookController, ChannelWebhookController],
})
export class WebhooksModule {}
