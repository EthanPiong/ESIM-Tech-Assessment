import { Injectable } from '@nestjs/common';
import { AppLogger } from '../../../common/logger/app-logger.service.js';
import { CHANNEL_LISTING_RULES } from '../constants/channel-rules.js';
import { WEBSITE_CHANNEL } from './website-channel.js';
import type {
  ChannelAdapter,
  EsimDelivery,
} from '../interfaces/channel-adapter.interface.js';

/**
 * Our own website: orders come through our API, so there is no push, no
 * missed-event pull and no price push.
 */
@Injectable()
export class WebsiteAdapter implements ChannelAdapter {
  readonly channel = WEBSITE_CHANNEL;
  readonly rules = CHANNEL_LISTING_RULES.WEBSITE;

  constructor(private readonly logger: AppLogger) {}

  /** Email is stubbed; the QR code itself is never logged */
  async deliver(delivery: EsimDelivery): Promise<void> {
    this.logger.pino.info(
      {
        stage: 'DELIVER',
        orderRef: delivery.orderRef,
        esimId: delivery.esimId,
        email: delivery.email,
      },
      'stub: eSIM emailed to the website buyer',
    );
  }
}
