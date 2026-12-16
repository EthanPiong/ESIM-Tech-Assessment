import { Module } from '@nestjs/common';
import { LoggerModule } from '../../common/logger/logger.module.js';
import { LazadaApiModule } from '../../integrations/lazada/lazada-api.module.js';
import { ShopeeApiModule } from '../../integrations/shopee/shopee-api.module.js';
import type { Channel } from '../../generated/prisma/client.js';
import {
  CHANNEL_REGISTRY,
  type ChannelAdapter,
} from './interfaces/channel-adapter.interface.js';
import { LazadaAdapter } from './lazada/lazada.adapter.js';
import { ShopeeAdapter } from './shopee/shopee.adapter.js';
import { WebsiteAdapter } from './website/website.adapter.js';

/**
 * All channels behind one registry. A new channel adds its adapter
 * to `inject` and nothing else in the business modules changes.
 */
@Module({
  imports: [LoggerModule, ShopeeApiModule, LazadaApiModule],
  providers: [
    WebsiteAdapter,
    ShopeeAdapter,
    LazadaAdapter,
    {
      provide: CHANNEL_REGISTRY,
      inject: [WebsiteAdapter, ShopeeAdapter, LazadaAdapter],
      useFactory: (...adapters: ChannelAdapter[]) =>
        new Map<Channel, ChannelAdapter>(
          adapters.map((adapter) => [adapter.channel, adapter]),
        ),
    },
  ],
  exports: [CHANNEL_REGISTRY],
})
export class ChannelsModule {}
