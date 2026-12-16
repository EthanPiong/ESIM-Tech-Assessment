import { Module } from '@nestjs/common';
import { JobsModule } from '../../common/jobs/jobs.module.js';
import { LocksModule } from '../../common/locks/locks.module.js';
import { LoggerModule } from '../../common/logger/logger.module.js';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { ChannelsModule } from '../channels/channels.module.js';
import { ExchangeRateRepository } from './exchange-rate.repository.js';
import { ExchangeRateService } from './exchange-rate.service.js';
import { PriceSyncJob } from './price-sync.job.js';
import { PriceSyncRepository } from './price-sync.repository.js';
import { PriceSyncService } from './price-sync.service.js';
import { PricingService } from './pricing.service.js';

@Module({
  imports: [
    PrismaModule,
    LoggerModule,
    LocksModule,
    JobsModule,
    ChannelsModule,
  ],
  providers: [
    ExchangeRateService,
    ExchangeRateRepository,
    PricingService,
    PriceSyncRepository,
    PriceSyncService,
    PriceSyncJob,
  ],
  exports: [ExchangeRateService, PricingService, PriceSyncService],
})
export class PricingModule {}
