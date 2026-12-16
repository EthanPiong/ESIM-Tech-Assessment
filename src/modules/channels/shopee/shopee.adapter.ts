import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { allocate } from '../../../common/money/allocate.js';
import { AppLogger } from '../../../common/logger/app-logger.service.js';
import type { Env } from '../../../config/env.schema.js';
import { ShopeeApiClient } from '../../../integrations/shopee/shopee-api.client.js';
import type { ShopeeReturn } from '../../../integrations/shopee/shopee-api.types.js';
import { CHANNEL_LISTING_RULES } from '../constants/channel-rules.js';
import {
  type ChannelAdapter,
  type ChannelEvent,
  type CommonOrder,
  type CommonOrderState,
  type CommonRefund,
  type CommonRefundState,
  type EsimDelivery,
  type MissedBatch,
  type PriceLine,
} from '../interfaces/channel-adapter.interface.js';
import { InvalidPushSignatureError } from '../exceptions/invalid-push-signature.exception.js';

/** Push codes we act on (doc/05 rows 5.3, 5.4) */
const ORDER_STATUS_PUSH = 3;
const RETURN_UPDATE_PUSH = 29;

/** doc/05 row 4.1; everything after payment counts as paid */
const ORDER_STATES: Record<string, CommonOrderState> = {
  UNPAID: 'UNPAID',
  READY_TO_SHIP: 'PAID',
  PROCESSED: 'PAID',
  RETRY_SHIP: 'PAID',
  SHIPPED: 'PAID',
  TO_CONFIRM_RECEIVE: 'PAID',
  TO_RETURN: 'PAID',
  COMPLETED: 'PAID',
  // "The order's cancelation is under processing" (doc/05 row 4.1): the seller may still reject it
  IN_CANCEL: 'CANCEL_REQUEST',
  CANCELLED: 'CANCELLED',
};

/** doc/05 row 6.3 */
const RETURN_STATES: Record<string, CommonRefundState> = {
  REQUESTED: 'PENDING',
  PROCESSING: 'PENDING',
  JUDGING: 'PENDING',
  SELLER_DISPUTE: 'PENDING',
  ACCEPTED: 'ACCEPT',
  CLOSED: 'ACCEPT',
  CANCELLED: 'REJECT',
};

@Injectable()
export class ShopeeAdapter implements ChannelAdapter {
  readonly channel = 'SHOPEE' as const;
  readonly rules = CHANNEL_LISTING_RULES.SHOPEE;
  readonly pushAnswer;

  constructor(
    private readonly api: ShopeeApiClient,
    private readonly config: ConfigService<Env, true>,
    private readonly logger: AppLogger,
  ) {
    this.pushAnswer = {
      order: 'AFTER_WRITE' as const,
      deadlineMs: config.get('SHOPEE_PUSH_DEADLINE_MS', { infer: true }),
    };
  }

  parsePush(
    rawBody: Buffer,
    headers: Record<string, string | undefined>,
  ): ChannelEvent[] {
    if (!this.api.verifyPush(rawBody, headers.authorization)) {
      throw new InvalidPushSignatureError(this.channel);
    }
    const message = JSON.parse(rawBody.toString('utf8')) as {
      code: number;
      data?: Record<string, unknown>;
    };
    return [toEvent(message.code, message.data ?? {})];
  }

  /**
   * Lost pushes, 100 per page (doc/05 5.9a). The page is confirmed with its
   * last_message_id only after every event in it is stored; if we crash in
   * between, Shopee returns it again and the order unique key absorbs it.
   */
  async *fetchMissed(): AsyncIterable<MissedBatch> {
    for (;;) {
      const page = await this.api.getLostPushMessages();
      const lastMessageId = page.lastMessageId;
      if (lastMessageId === null) return;
      yield {
        events: page.messages.map((message) =>
          toEvent(message.code, message.data),
        ),
        confirm: () => this.api.confirmConsumedLostPushMessage(lastMessageId),
      };
      if (!page.hasNextPage) return;
    }
  }

  async getOrder(orderRef: string): Promise<CommonOrder | null> {
    const order = await this.api.getOrderDetail(orderRef);
    if (!order) return null;
    return {
      channel: this.channel,
      channelRef: order.order_sn,
      state: ORDER_STATES[order.order_status] ?? 'UNPAID',
      channelCurrency: order.currency,
      buyerTotal: String(order.total_amount),
      orderTime: new Date(order.create_time * 1000),
      // Same item and model bought twice is one line with a quantity (doc/05 row 4.8)
      items: order.item_list.map((item) => ({
        channelRef: `${item.item_id}:${item.model_id}`,
        variationRef: String(item.model_id),
        quantity: item.model_quantity_purchased,
        buyerPrice: String(item.model_discounted_price),
      })),
    };
  }

  async getRefund(refundRef: string): Promise<CommonRefund | null> {
    const detail = await this.api.getReturnDetail(refundRef);
    return {
      channelRef: detail.return_sn,
      orderRef: detail.order_sn,
      state: RETURN_STATES[detail.status] ?? 'PENDING',
      lines: this.refundLines(detail),
    };
  }

  /**
   * Whitelisted shops get each item's refund amount; others only the total,
   * which we spread by item price x units (doc/05 row 6.5).
   */
  private refundLines(detail: ShopeeReturn): CommonRefund['lines'] {
    const whitelisted = this.config.get('SHOPEE_PARTIAL_REFUND_WHITELIST', {
      infer: true,
    });
    const items = detail.item;
    const amounts =
      whitelisted && items.every((item) => item.refund_amount !== undefined)
        ? items.map((item) => String(item.refund_amount))
        : allocate(
            String(detail.refund_amount),
            items.map((item) => String(item.item_price * item.amount)),
            detail.currency,
          ).map((amount) => amount.toFixed());
    return items.map((item, index) => ({
      orderItemRef: `${item.item_id}:${item.model_id}`,
      units: item.amount,
      buyerRefund: amounts[index],
    }));
  }

  getPayout(orderRef: string): Promise<string | null> {
    return this.api.getEscrowAmount(orderRef);
  }

  /** One update_price call per item: all its models at once (doc/05 rows 2.5, 2.6) */
  async pushPrices(listingRef: string, prices: PriceLine[]): Promise<void> {
    await this.api.updatePrice(
      Number(listingRef),
      prices.map((line) => ({
        model_id: Number(line.variationRef),
        original_price: Number(line.price),
      })),
    );
  }

  async readPrices(listingRef: string): Promise<PriceLine[]> {
    const models = await this.api.getModelPrices(Number(listingRef));
    return models.map((model) => ({
      variationRef: String(model.model_id),
      price: String(model.original_price),
    }));
  }

  /**
   * The QR code goes to the buyer through Shopee chat; stubbed here (no
   * real messages are sent). Shipping happens once per order.
   */
  async deliver(delivery: EsimDelivery): Promise<void> {
    this.logger.pino.info(
      {
        stage: 'DELIVER',
        orderRef: delivery.orderRef,
        esimId: delivery.esimId,
      },
      'stub: eSIM sent to the Shopee buyer by chat',
    );
  }

  async completeOrder(orderRef: string): Promise<void> {
    await this.api.shipOrder(orderRef, orderRef);
  }
}

function toEvent(code: number, data: Record<string, unknown>): ChannelEvent {
  if (code === ORDER_STATUS_PUSH && typeof data.ordersn === 'string') {
    return { kind: 'ORDER', orderRef: data.ordersn };
  }
  if (code === RETURN_UPDATE_PUSH && typeof data.return_sn === 'string') {
    return { kind: 'REFUND', refundRef: data.return_sn };
  }
  return { kind: 'IGNORED', reason: `push code ${code}` };
}
