import { Inject, Injectable } from '@nestjs/common';
import { runWithContext } from '../../common/context/request-context.js';
import { isTemporaryHttpFailure } from '../../common/http/json-http.client.js';
import { JobLockRepository } from '../../common/locks/job-lock.repository.js';
import { AppLogger } from '../../common/logger/app-logger.service.js';
import type { Channel } from '../../generated/prisma/client.js';
import {
  CHANNEL_REGISTRY,
  type ChannelRegistry,
} from '../channels/interfaces/channel-adapter.interface.js';
import { EsimRepository } from './esim.repository.js';
import { SHIPPABLE_STATUSES } from './helpers/order-status.js';

@Injectable()
export class EsimDeliveryService {
  constructor(
    private readonly esims: EsimRepository,
    @Inject(CHANNEL_REGISTRY) private readonly channels: ChannelRegistry,
    private readonly locks: JobLockRepository,
    private readonly logger: AppLogger,
  ) {}

  /**
   * READY -> COMPLETE first, then hand over: a duplicate webhook or a second
   * process loses the update and delivers nothing (O9). eSIMs with an active
   * refund or of a cancelled order are not delivered (R4, O19).
   */
  async deliver(esimId: string): Promise<boolean> {
    return runWithContext({ esimId }, async () => {
      const esim = await this.esims.findDelivery(esimId);
      if (!esim?.qrCode) return false;
      const order = esim.orderItem.order;
      return runWithContext(
        { orderId: order.id, channel: order.channel },
        async () => {
          if (!(await this.esims.claimForDelivery(esimId))) return false;
          const adapter = this.channels.get(order.channel);
          try {
            await adapter?.deliver({
              orderRef: order.channelRef,
              orderItemRef: esim.orderItem.channelRef,
              esimId,
              qrCode: esim.qrCode as string,
              email: order.email,
            });
          } catch (error) {
            await this.esims.releaseDelivery(esimId);
            this.logger.pino.error(
              { err: error, stage: 'DELIVER' },
              'delivery failed, will retry',
            );
            return false;
          }
          await this.afterChange(order.id);
          return true;
        },
      );
    });
  }

  /** Re-sums the order; once it is done, ships it on the channel */
  async afterChange(orderId: string): Promise<void> {
    const { after } = await this.esims.refreshOrderStatus(orderId);
    if (SHIPPABLE_STATUSES.includes(after)) await this.shipOnChannel(orderId);
  }

  /** Channels that ship an order once it is done (Shopee: ship_order) */
  shippingChannels(): Channel[] {
    return [...this.channels.values()]
      .filter((adapter) => adapter.completeOrder !== undefined)
      .map((adapter) => adapter.channel);
  }

  /**
   * Tells the channel the order is done, at most once at a time per order
   * (advisory lock). The time is saved only after the call: a crash in
   * between sends it again, while a lost call lets Shopee cancel the order.
   * A temporary failure is sent again by the sweep; a refusal would be
   * refused again, so it is logged for a person and not sent again.
   */
  async shipOnChannel(orderId: string): Promise<void> {
    await this.locks.runExclusive(`order-ship:${orderId}`, async () => {
      const order = await this.esims.findOrderChannel(orderId);
      const adapter = this.channels.get(order.channel);
      if (
        !adapter?.completeOrder ||
        order.channelShipTime !== null ||
        !SHIPPABLE_STATUSES.includes(order.status)
      )
        return;
      try {
        await adapter.completeOrder(order.channelRef);
      } catch (error) {
        if (isTemporaryHttpFailure(error)) {
          this.logger.pino.warn(
            { err: error, stage: 'COMPLETE_ORDER', orderId },
            'channel could not ship the order; the sweep sends it again',
          );
          return;
        }
        this.logger.pino.error(
          { err: error, stage: 'COMPLETE_ORDER', orderId },
          'channel refused to ship the order; not sent again',
        );
      }
      await this.esims.saveChannelShip(orderId);
    });
  }
}
