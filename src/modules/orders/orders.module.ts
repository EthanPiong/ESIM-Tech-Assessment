import { Module } from '@nestjs/common';
import { BackgroundModule } from '../../common/background/background.module.js';
import { LoggerModule } from '../../common/logger/logger.module.js';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { EsimModule } from '../esim/esim.module.js';
import { PricingModule } from '../pricing/pricing.module.js';
import { OrderIntakeService } from './order-intake.service.js';
import { OrdersController } from './orders.controller.js';
import { OrdersRepository } from './orders.repository.js';
import { WebsiteOrderService } from './website-order.service.js';

/**
 * Orders themselves: the website checkout, storing an order once whichever
 * channel it came from, and reading an order back. What channels send us
 * arrives through ChannelEventsModule.
 */
@Module({
  imports: [
    PrismaModule,
    LoggerModule,
    BackgroundModule,
    PricingModule,
    EsimModule,
  ],
  controllers: [OrdersController],
  providers: [OrdersRepository, OrderIntakeService, WebsiteOrderService],
  exports: [OrderIntakeService, OrdersRepository],
})
export class OrdersModule {}
