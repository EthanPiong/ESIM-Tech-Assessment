import { Module } from '@nestjs/common';
import { ShopeeApiClient } from './shopee-api.client.js';

@Module({
  providers: [ShopeeApiClient],
  exports: [ShopeeApiClient],
})
export class ShopeeApiModule {}
