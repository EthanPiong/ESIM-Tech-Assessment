import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { requestJson } from '../../common/http/json-http.client.js';
import { RateLimiter } from '../../common/http/rate-limiter.js';
import type { Env } from '../../config/env.schema.js';
import type {
  LazadaOrder,
  LazadaOrderItem,
  LazadaReverseOrder,
  LazadaSkuPrice,
  LazadaTransaction,
} from './lazada-api.types.js';
import {
  hasValidLazadaPushSignature,
  signLazadaRequest,
} from './lazada-signature.js';

interface LazadaEnvelope<T> {
  code: string;
  message?: string;
  data?: T;
}

export class LazadaApiError extends Error {
  constructor(
    readonly path: string,
    readonly code: string,
    message: string,
  ) {
    super(`Lazada ${path} failed: ${code} ${message}`);
    this.name = 'LazadaApiError';
  }
}

const TIMEOUT_MS = 2_000;
/** Lazada answers 901 above its QPS (doc/06 row 2.3); 10 per second stays below it */
const CALLS_PER_SECOND = 10;

/**
 * DeliverDigital (doc/06 rows 3.7, 3.8). Our evidence names the API and its
 * `orders` parameter but not its path; confirm this path in the Lazada
 * console before going live (README assumptions).
 */
export const LAZADA_DELIVER_DIGITAL_PATH = '/order/digital/delivery';

/**
 * Lazada Open Platform, the calls this shop needs. Inputs and outputs use
 * Lazada's own fields; modules/channels/lazada translates them.
 */
@Injectable()
export class LazadaApiClient {
  private readonly limiter = new RateLimiter(CALLS_PER_SECOND);

  constructor(private readonly config: ConfigService<Env, true>) {}

  verifyPush(rawBody: Buffer, authorization: string | undefined): boolean {
    return hasValidLazadaPushSignature({
      appKey: this.config.get('LAZADA_APP_KEY', { infer: true }),
      rawBody,
      authorization,
      appSecret: this.config.get('LAZADA_APP_SECRET', { infer: true }),
    });
  }

  getOrder(orderId: string): Promise<LazadaOrder> {
    return this.call<LazadaOrder>('GET', '/order/get', { order_id: orderId });
  }

  getOrderItems(orderId: string): Promise<LazadaOrderItem[]> {
    return this.call<LazadaOrderItem[]>('GET', '/order/items/get', {
      order_id: orderId,
    });
  }

  /** Orders updated after a time, oldest first (doc/06 row 4.6) */
  async getOrdersUpdatedAfter(
    updatedAfter: Date,
    offset: number,
    limit: number,
  ): Promise<LazadaOrder[]> {
    const response = await this.call<{ orders: LazadaOrder[] }>(
      'GET',
      '/orders/get',
      {
        update_after: updatedAfter.toISOString(),
        sort_by: 'updated_at',
        sort_direction: 'ASC',
        offset: String(offset),
        limit: String(limit),
      },
    );
    return response.orders;
  }

  getReverseOrder(reverseOrderId: string): Promise<LazadaReverseOrder> {
    return this.call<LazadaReverseOrder>(
      'GET',
      '/reverse/getreverseordersforseller',
      {
        reverse_order_id: reverseOrderId,
      },
    );
  }

  /** At most 50 SKUs per call, 20 recommended (doc/06 rows 2.1, 2.2) */
  async updatePrices(prices: LazadaSkuPrice[]): Promise<void> {
    const skus = prices
      .map(
        (price) =>
          `<Sku><ItemId>${price.itemId}</ItemId><SkuId>${price.skuId}</SkuId><Price>${price.price}</Price></Sku>`,
      )
      .join('');
    await this.call('POST', '/product/price_quantity/update', {
      payload: `<Request><Product><Skus>${skus}</Skus></Product></Request>`,
    });
  }

  async getSkuPrices(itemId: string): Promise<LazadaSkuPrice[]> {
    const response = await this.call<{
      skus: { SkuId: number; price: number }[];
    }>('GET', '/product/item/get', { item_id: itemId });
    return response.skus.map((sku) => ({
      itemId,
      skuId: String(sku.SkuId),
      price: String(sku.price),
    }));
  }

  /** Every finance line of one order; re-read in full each time (doc/02 Order.channelPayout) */
  getOrderTransactions(
    orderId: string,
    from: Date,
    to: Date,
  ): Promise<LazadaTransaction[]> {
    return this.call<LazadaTransaction[]>(
      'GET',
      '/finance/transaction/details/get',
      {
        trade_order_id: orderId,
        start_time: from.toISOString().slice(0, 10),
        end_time: to.toISOString().slice(0, 10),
        limit: '500',
      },
    );
  }

  async deliverDigital(orderId: string, orderItemIds: string[]): Promise<void> {
    await this.call('POST', LAZADA_DELIVER_DIGITAL_PATH, {
      orders: JSON.stringify([
        { order_id: orderId, order_item_list: orderItemIds },
      ]),
    });
  }

  private async call<T>(
    method: 'GET' | 'POST',
    path: string,
    parameters: Record<string, string>,
  ): Promise<T> {
    const signed: Record<string, string> = {
      ...parameters,
      app_key: this.config.get('LAZADA_APP_KEY', { infer: true }),
      access_token: this.config.get('LAZADA_ACCESS_TOKEN', { infer: true }),
      timestamp: String(Date.now()),
      sign_method: 'sha256',
    };
    signed.sign = signLazadaRequest(
      path,
      signed,
      this.config.get('LAZADA_APP_SECRET', { infer: true }),
    );
    const query = new URLSearchParams(signed);
    const envelope = await requestJson<LazadaEnvelope<T>>(
      {
        method,
        url: `${this.config.get('LAZADA_BASE_URL', { infer: true })}${path}?${query}`,
        timeoutMs: TIMEOUT_MS,
      },
      this.limiter,
    );
    if (envelope.code !== '0')
      throw new LazadaApiError(path, envelope.code, envelope.message ?? '');
    return envelope.data as T;
  }
}
