import { Module } from '@nestjs/common';
import { BackgroundModule } from '../../common/background/background.module.js';
import { JobsModule } from '../../common/jobs/jobs.module.js';
import { LocksModule } from '../../common/locks/locks.module.js';
import { LoggerModule } from '../../common/logger/logger.module.js';
import { ProviderModule } from '../../integrations/provider/provider.module.js';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { ChannelsModule } from '../channels/channels.module.js';
import { EsimDeliveryService } from './esim-delivery.service.js';
import { EsimPurchaseService } from './esim-purchase.service.js';
import { EsimSyncJob } from './esim-sync.job.js';
import { EsimSyncService } from './esim-sync.service.js';
import { EsimRepository } from './esim.repository.js';
import { ProviderWebhookService } from './provider-webhook.service.js';

@Module({
  imports: [
    PrismaModule,
    LoggerModule,
    BackgroundModule,
    JobsModule,
    LocksModule,
    ProviderModule,
    ChannelsModule,
  ],
  providers: [
    EsimRepository,
    EsimPurchaseService,
    EsimDeliveryService,
    ProviderWebhookService,
    EsimSyncService,
    EsimSyncJob,
  ],
  exports: [
    EsimPurchaseService,
    EsimDeliveryService,
    EsimSyncService,
    ProviderWebhookService,
  ],
})
export class EsimModule {}
