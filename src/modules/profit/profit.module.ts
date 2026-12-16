import { Module } from '@nestjs/common';
import { LoggerModule } from '../../common/logger/logger.module.js';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { ChannelsModule } from '../channels/channels.module.js';
import { ProfitController } from './profit.controller.js';
import { ProfitRepository } from './profit.repository.js';
import { ProfitService } from './profit.service.js';

@Module({
  imports: [PrismaModule, LoggerModule, ChannelsModule],
  controllers: [ProfitController],
  providers: [ProfitService, ProfitRepository],
  exports: [ProfitService],
})
export class ProfitModule {}
