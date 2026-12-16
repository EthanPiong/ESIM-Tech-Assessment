import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { fromMinorUnits } from '../../../common/money/allocate.js';
import { toDecimal } from '../../../common/money/money.js';
import type { Env } from '../../../config/env.schema.js';
import { LazadaApiClient } from '../../../integrations/lazada/lazada-api.client.js';
import { CHANNEL_LISTING_RULES } from '../constants/channel-rules.js';
import {
  type ChannelAdapter,
  type ChannelEvent,
  type CommonOrder,
  type CommonOrderState,
  type CommonRefund,
  type EsimDelivery,
  type MissedBatch,
  type PriceLine,
} from '../interfaces/channel-adapter.interface.js';
import { InvalidPushSignatureError } from '../exceptions/invalid-push-signature.exception.js';

/** Trade and reverse order messages (doc/06 row 4.2) */
const TRADE_ORDER_MESSAGE = 0;
const REVERSE_ORDER_MESSAGE = 10;
/** Lazada answers a push within 500 ms or retries (doc/06 row 4.4) */
const PUSH_ANSWER_MS = 500;
const PULL_PAGE_SIZE = 100;
/** SKUs per price update call: at most 50, 20 recommended (doc/06 row 2.1) */
const PRICE_UPDATE_BATCH = 20;
const ORDER_CURRENCY = 'MYR';

/** doc/06 row 3.1 */
const ORDER_STATES: Record<string, CommonOrderState> = {
  unpaid: 'UNPAID',
  canceled: 'CANCELLED',
  failed: 'CANCELLED',
};

/**
 * reverse_status values: doc/06 row 5.5 names the field but our evidence does
 * not list its values; these are assumed and listed in the README assumptions.
 * Anything else counts as still pending.
 */
const REFUND_REJECTED = new Set([
  'CANCEL_SUCCESS',
  'REFUND_REJECT',
  'REQUEST_REJECT',
  'CLOSED',
]);
const REFUND_ACCEPTED = new Set(['REFUND_SUCCESS', 'REFUND_PAID', 'SUCCESS']);

@Injectable()
export class LazadaAdapter implements ChannelAdapter {
  readonly channel = 'LAZADA' as const;
  readonly rules = CHANNEL_LISTING_RULES.LAZADA;
  readonly pushAnswer = {
    order: 'BEFORE_WRITE' as const,
    deadlineMs: PUSH_ANSWER_MS,
  };

  /** Kept in memory only; a restart looks back LAZADA_STARTUP_LOOKBACK_HOURS */
  private lastPull: Date | undefined;

  constructor(
    private readonly api: LazadaApiClient,
    private readonly config: ConfigService<Env, true>,
  ) {}

  parsePush(
    rawBody: Buffer,
    headers: Record<string, string | undefined>,
  ): ChannelEvent[] {
    if (!this.api.verifyPush(rawBody, headers.authorization)) {
      throw new InvalidPushSignatureError(this.channel);
    }
    const message = JSON.parse(rawBody.toString('utf8')) as {
      message_type: number;
      data?: {
        trade_order_id?: string | number;
        reverse_order_id?: string | number;
      };
    };
    if (
      message.message_type === TRADE_ORDER_MESSAGE &&
      message.data?.trade_order_id
    ) {
      return [{ kind: 'ORDER', orderRef: String(message.data.trade_order_id) }];
    }
    if (
      message.message_type === REVERSE_ORDER_MESSAGE &&
      message.data?.reverse_order_id
    ) {
      return [
        { kind: 'REFUND', refundRef: String(message.data.reverse_order_id) },
      ];
    }
    return [
      { kind: 'IGNORED', reason: `message type ${message.message_type}` },
    ];
  }

  /**
   * Orders updated since the last successful pull minus an overlap; after a
   * restart, the last few days. The pull time only moves on when
   * every batch was confirmed, so a failure is pulled again next round.
   */
  async *fetchMissed(): AsyncIterable<MissedBatch> {
    const startedAt = new Date();
    const overlapMs =
      this.config.get('LAZADA_PULL_OVERLAP_MINUTES', { infer: true }) * 60_000;
    const lookbackMs =
      this.config.get('LAZADA_STARTUP_LOOKBACK_HOURS', { infer: true }) *
      3_600_000;
    const since = this.lastPull
      ? new Date(this.lastPull.getTime() - overlapMs)
      : new Date(startedAt.getTime() - lookbackMs);

    let unconfirmed = 0;
    for (let offset = 0; ; offset += PULL_PAGE_SIZE) {
      const orders = await this.api.getOrdersUpdatedAfter(
        since,
        offset,
        PULL_PAGE_SIZE,
      );
      if (orders.length > 0) {
        unconfirmed++;
        yield {
          events: orders.map((order) => ({
            kind: 'ORDER',
            orderRef: String(order.order_id),
          })),
          confirm: async () => {
            unconfirmed--;
          },
        };
      }
      if (orders.length < PULL_PAGE_SIZE) break;
    }
    if (unconfirmed === 0) this.lastPull = startedAt;
  }

  async getOrder(orderRef: string): Promise<CommonOrder | null> {
    const [order, items] = await Promise.all([
      this.api.getOrder(orderRef),
      this.api.getOrderItems(orderRef),
    ]);
    const currency = items[0]?.currency ?? ORDER_CURRENCY;
    const status = order.statuses[0] ?? 'unpaid';
    return {
      channel: this.channel,
      channelRef: String(order.order_id),
      state: ORDER_STATES[status] ?? 'PAID',
      channelCurrency: currency,
      buyerTotal: items
        .reduce((sum, item) => sum.plus(item.paid_price), toDecimal('0'))
        .toFixed(),
      orderTime: new Date(order.created_at),
      // One order item per unit, even for two identical items (doc/06 row 3.6)
      items: items.map((item) => ({
        channelRef: String(item.order_item_id),
        variationRef: item.sku_id,
        quantity: 1,
        buyerPrice: item.paid_price,
      })),
    };
  }

  async getRefund(refundRef: string): Promise<CommonRefund | null> {
    const reverse = await this.api.getReverseOrder(refundRef);
    const lines = reverse.reverse_order_lines.filter(
      (line) => line.is_need_refund,
    );
    const statuses = lines.map((line) => line.reverse_status);
    const state = statuses.every((status) => REFUND_REJECTED.has(status))
      ? 'REJECT'
      : statuses.every((status) => REFUND_ACCEPTED.has(status))
        ? 'ACCEPT'
        : 'PENDING';
    return {
      channelRef: String(reverse.reverse_order_id),
      orderRef: String(reverse.trade_order_id),
      state,
      // refund_amount is in cents (doc/06 row 5.2)
      lines: lines.map((line) => ({
        orderItemRef: String(line.trade_order_line_id),
        units: 1,
        buyerRefund: fromMinorUnits(
          line.refund_amount,
          ORDER_CURRENCY,
        ).toFixed(),
      })),
    };
  }

  /** Sum of every finance line of the order, re-read in full each time (F5) */
  async getPayout(orderRef: string, orderTime: Date): Promise<string | null> {
    const lines = await this.api.getOrderTransactions(
      orderRef,
      orderTime,
      new Date(),
    );
    if (lines.length === 0) return null;
    return lines
      .reduce((sum, line) => sum.plus(line.amount), toDecimal('0'))
      .toFixed();
  }

  /** A listing can have 60 SKUs, more than one call takes: sent in batches */
  async pushPrices(listingRef: string, prices: PriceLine[]): Promise<void> {
    for (let start = 0; start < prices.length; start += PRICE_UPDATE_BATCH) {
      await this.api.updatePrices(
        prices.slice(start, start + PRICE_UPDATE_BATCH).map((line) => ({
          itemId: listingRef,
          skuId: line.variationRef,
          price: line.price,
        })),
      );
    }
  }

  async readPrices(listingRef: string): Promise<PriceLine[]> {
    const skus = await this.api.getSkuPrices(listingRef);
    return skus.map((sku) => ({ variationRef: sku.skuId, price: sku.price }));
  }

  /** One unit per order item, so each eSIM marks its own item delivered */
  async deliver(delivery: EsimDelivery): Promise<void> {
    await this.api.deliverDigital(delivery.orderRef, [delivery.orderItemRef]);
  }
}
