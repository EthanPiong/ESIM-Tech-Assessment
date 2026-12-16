import { createHmac } from 'node:crypto';
import { LazadaApiClient } from '../../src/integrations/lazada/lazada-api.client.js';
import type {
  LazadaOrder,
  LazadaOrderItem,
  LazadaReverseOrder,
  LazadaSkuPrice,
} from '../../src/integrations/lazada/lazada-api.types.js';
import { ShopeeApiClient } from '../../src/integrations/shopee/shopee-api.client.js';
import type {
  ShopeeLostPushPage,
  ShopeeModelPrice,
  ShopeeOrder,
  ShopeePushMessage,
  ShopeeReturn,
} from '../../src/integrations/shopee/shopee-api.types.js';

/** In-memory Shopee: the same signatures as the real one, no HTTP. */
export class FakeShopeeApi extends ShopeeApiClient {
  readonly orders = new Map<string, ShopeeOrder>();
  readonly returns = new Map<string, ShopeeReturn>();
  readonly lostPushes: ShopeePushMessage[] = [];
  readonly confirmed: number[] = [];
  readonly shipped: string[] = [];
  /** item_id -> model prices as the platform holds them */
  readonly prices = new Map<number, ShopeeModelPrice[]>();
  readonly priceUpdates: { itemId: number; prices: ShopeeModelPrice[] }[] = [];
  /** item ids whose price update the platform refuses */
  readonly refusePriceFor = new Set<number>();
  readonly escrow = new Map<string, string>();
  private nextMessageId = 1;

  override async getOrderDetail(orderSn: string) {
    return this.orders.get(orderSn) ?? null;
  }
  override async getLostPushMessages(): Promise<ShopeeLostPushPage> {
    const page = this.lostPushes.splice(0, 100);
    const lastMessageId = page.length > 0 ? this.nextMessageId++ : null;
    return {
      messages: page,
      hasNextPage: this.lostPushes.length > 0,
      lastMessageId,
    };
  }
  override async confirmConsumedLostPushMessage(lastMessageId: number) {
    this.confirmed.push(lastMessageId);
  }
  override async getReturnDetail(returnSn: string) {
    const found = this.returns.get(returnSn);
    if (!found) throw new Error(`no return ${returnSn}`);
    return found;
  }
  override async updatePrice(itemId: number, prices: ShopeeModelPrice[]) {
    this.priceUpdates.push({ itemId, prices });
    if (this.refusePriceFor.has(itemId))
      throw new Error('price update refused: item in a promotion');
    const current = new Map(
      (this.prices.get(itemId) ?? []).map((model) => [model.model_id, model]),
    );
    for (const model of prices) current.set(model.model_id, model);
    this.prices.set(itemId, [...current.values()]);
  }
  override async getModelPrices(itemId: number) {
    return this.prices.get(itemId) ?? [];
  }
  override async getEscrowAmount(orderSn: string) {
    return this.escrow.get(orderSn) ?? null;
  }
  override async shipOrder(orderSn: string) {
    this.shipped.push(orderSn);
  }

  /** The push body and its Authorization header, signed like Shopee (url|body) */
  signedPush(body: object): { body: string; authorization: string } {
    const text = JSON.stringify(body);
    const authorization = createHmac('sha256', 'test-shopee-partner-key')
      .update(`http://localhost:3000/webhooks/channels/shopee|${text}`)
      .digest('hex');
    return { body: text, authorization };
  }
}

/** In-memory Lazada */
export class FakeLazadaApi extends LazadaApiClient {
  readonly orders = new Map<
    string,
    { order: LazadaOrder; items: LazadaOrderItem[] }
  >();
  readonly reverses = new Map<string, LazadaReverseOrder>();
  readonly delivered: { orderId: string; orderItemIds: string[] }[] = [];
  readonly prices = new Map<string, LazadaSkuPrice>();
  /** SKUs per price update call, in order */
  readonly priceUpdateSizes: number[] = [];
  readonly transactions = new Map<string, string[]>();

  override async getOrder(orderId: string) {
    const found = this.orders.get(orderId);
    if (!found) throw new Error(`no order ${orderId}`);
    return found.order;
  }
  override async getOrderItems(orderId: string) {
    return this.orders.get(orderId)?.items ?? [];
  }
  override async getOrdersUpdatedAfter(
    since: Date,
    offset: number,
    limit: number,
  ) {
    return [...this.orders.values()]
      .map((entry) => entry.order)
      .filter((order) => new Date(order.updated_at) >= since)
      .slice(offset, offset + limit);
  }
  override async getReverseOrder(reverseOrderId: string) {
    const found = this.reverses.get(reverseOrderId);
    if (!found) throw new Error(`no reverse order ${reverseOrderId}`);
    return found;
  }
  override async updatePrices(prices: LazadaSkuPrice[]) {
    this.priceUpdateSizes.push(prices.length);
    // The real API refuses more than 50 SKUs in one call (doc/06 row 2.1)
    if (prices.length > 50)
      throw new Error(
        `price update refused: ${prices.length} SKUs, at most 50`,
      );
    for (const price of prices) this.prices.set(price.skuId, price);
  }
  override async getSkuPrices(itemId: string) {
    return [...this.prices.values()].filter((price) => price.itemId === itemId);
  }
  override async getOrderTransactions(orderId: string) {
    return (this.transactions.get(orderId) ?? []).map((amount) => ({
      order_no: orderId,
      orderItem_no: orderId,
      amount,
      transaction_type: 'Item Price Credit',
    }));
  }
  override async deliverDigital(orderId: string, orderItemIds: string[]) {
    this.delivered.push({ orderId, orderItemIds });
  }

  signedPush(body: object): { body: string; authorization: string } {
    const text = JSON.stringify(body);
    const authorization = createHmac('sha256', 'test-lazada-app-secret')
      .update(`100002${text}`)
      .digest('hex');
    return { body: text, authorization };
  }
}
