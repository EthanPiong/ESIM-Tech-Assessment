import { Module } from '@nestjs/common';
import { LazadaApiClient } from './lazada-api.client.js';

@Module({
  providers: [LazadaApiClient],
  exports: [LazadaApiClient],
})
export class LazadaApiModule {}
