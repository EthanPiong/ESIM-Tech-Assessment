import { Module } from '@nestjs/common';
import { PROVIDER_CLIENT } from './provider-client.interface.js';
import { ProviderHttpClient } from './provider-http.client.js';

/** The eSIM provider's API: a third-party client, not a business module. */
@Module({
  providers: [{ provide: PROVIDER_CLIENT, useClass: ProviderHttpClient }],
  exports: [PROVIDER_CLIENT],
})
export class ProviderModule {}
