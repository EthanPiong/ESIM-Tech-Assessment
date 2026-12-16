import { Inject, Injectable } from '@nestjs/common';
import { addToContext } from '../../common/context/request-context.js';
import { AppLogger } from '../../common/logger/app-logger.service.js';
import type { Channel } from '../../generated/prisma/client.js';
import {
  CHANNEL_REGISTRY,
  type ChannelEvent,
  type ChannelRegistry,
} from '../channels/interfaces/channel-adapter.interface.js';
import { RefundsService } from '../refunds/refunds.service.js';
import { OrderIntakeService } from '../orders/order-intake.service.js';

/**
 * One handler for a channel event, whether it came by push or by the poll
 *: fetch the full record through the adapter, then store it.
 * Throws when it could not be stored, so the caller answers non-2xx or does
 * not confirm the batch.
 */
@Injectable()
export class ChannelEventService {
  constructor(
    @Inject(CHANNEL_REGISTRY) private readonly channels: ChannelRegistry,
    private readonly intake: OrderIntakeService,
    private readonly refunds: RefundsService,
    private readonly logger: AppLogger,
  ) {}

  async handle(channel: Channel, event: ChannelEvent): Promise<void> {
    const adapter = this.channels.get(channel);
    if (!adapter) throw new Error(`No adapter for ${channel}`);
    addToContext({ channel });

    if (event.kind === 'ORDER') {
      const order = await adapter.getOrder?.(event.orderRef);
      if (!order)
        throw new Error(
          `${channel} order ${event.orderRef} not found on the channel`,
        );
      await this.intake.receive(order);
      return;
    }
    if (event.kind === 'REFUND') {
      const refund = await adapter.getRefund?.(event.refundRef);
      if (!refund)
        throw new Error(
          `${channel} refund ${event.refundRef} not found on the channel`,
        );
      await this.refunds.record(channel, refund);
      return;
    }
    this.logger.pino.debug(
      { stage: 'CHANNEL_EVENT', reason: event.reason },
      'event ignored',
    );
  }
}
