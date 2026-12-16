import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { LocksModule } from '../locks/locks.module.js';
import { LoggerModule } from '../logger/logger.module.js';
import { SyncJobScheduler } from './sync-job-scheduler.js';

@Module({
  imports: [ScheduleModule.forRoot(), LocksModule, LoggerModule],
  providers: [SyncJobScheduler],
  exports: [SyncJobScheduler],
})
export class JobsModule {}
