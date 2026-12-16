import {
  type MiddlewareConsumer,
  Module,
  type NestModule,
  StandardSchemaValidationPipe,
} from '@nestjs/common';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { RequestContextMiddleware } from './common/context/request-context.middleware.js';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter.js';
import { LoggerModule } from './common/logger/logger.module.js';
import { AppConfigModule } from './config/config.module.js';
import { CatalogModule } from './modules/catalog/catalog.module.js';
import { ChannelEventsModule } from './modules/channel-events/channel-events.module.js';
import { EsimModule } from './modules/esim/esim.module.js';
import { OrdersModule } from './modules/orders/orders.module.js';
import { RefundsModule } from './modules/refunds/refunds.module.js';
import { PricingModule } from './modules/pricing/pricing.module.js';
import { ProfitModule } from './modules/profit/profit.module.js';
import { WebhooksModule } from './webhooks/webhooks.module.js';

@Module({
  imports: [
    AppConfigModule,
    LoggerModule,
    PricingModule,
    CatalogModule,
    EsimModule,
    RefundsModule,
    OrdersModule,
    ChannelEventsModule,
    ProfitModule,
    WebhooksModule,
  ],
  providers: [
    // Validates every @Body/@Query/@Param that declares a Zod schema
    { provide: APP_PIPE, useValue: new StandardSchemaValidationPipe() },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestContextMiddleware).forRoutes('*');
  }
}
