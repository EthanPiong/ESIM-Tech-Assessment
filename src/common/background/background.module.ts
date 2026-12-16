import { Module } from '@nestjs/common';
import { LoggerModule } from '../logger/logger.module.js';
import { BackgroundTasks } from './background-tasks.js';

@Module({
  imports: [LoggerModule],
  providers: [BackgroundTasks],
  exports: [BackgroundTasks],
})
export class BackgroundModule {}
