import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { AppLogger } from '../../common/logger/app-logger.service.js';
import { PROVIDER_WEBHOOK_ACK } from '../../integrations/provider/provider-api.constants.js';
import { InvalidProviderSignatureError } from '../../integrations/provider/provider-client.interface.js';
import { ProviderWebhookService } from '../../modules/esim/provider-webhook.service.js';

/**
 * Our callback URL for the provider (provider-api 7): every answer is HTTP
 * 200; only the body says success. Anything but exactly
 * {"code":"0000","msg":"success"} makes the provider retry (7.1).
 */
@Controller('webhooks/provider')
export class ProviderWebhookController {
  constructor(
    private readonly webhooks: ProviderWebhookService,
    private readonly logger: AppLogger,
  ) {}

  @Post()
  @HttpCode(200)
  async receive(@Body() body: unknown): Promise<object> {
    try {
      await this.webhooks.handle(body);
      return PROVIDER_WEBHOOK_ACK;
    } catch (error) {
      if (error instanceof InvalidProviderSignatureError) {
        this.logger.pino.error(
          { stage: 'VERIFY_SIGNATURE' },
          'provider webhook signature rejected',
        );
        return { code: '1001', msg: 'invalid signature' };
      }
      this.logger.pino.error(
        { err: error, stage: 'PROVIDER_WEBHOOK' },
        'provider webhook not stored; asking for a retry',
      );
      return { code: '2000', msg: 'retry later' };
    }
  }
}
