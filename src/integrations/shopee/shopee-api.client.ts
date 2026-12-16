import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { requestJson } from '../../common/http/json-http.client.js';
import { RateLimiter } from '../../common/http/rate-limiter.js';
import type { Env } from '../../config/env.schema.js';
import type {
  ShopeeLostPushPage,
  ShopeeModelPrice,
  ShopeeOrder,
  ShopeePushMessage,
  ShopeeReturn,
} from './shopee-api.types.js';
import {
  hasValidShopeePushSignature,
  signShopeeRequest,
} from './shopee-signature.js';

interface ShopeeEnvelope<T> {
  error?: string;
  message?: string;
  response?: T;
}

export class ShopeeApiError extends Error {
  constructor(
    readonly path: string,
    readonly code: string,
    message: string,
  ) {
    super(`Shopee ${path} failed: ${code} ${message}`);
    this.name = 'ShopeeApiError';
  }
}

const TIMEOUT_MS = 2_000;
/** Shopee publishes limits per app and shop; 10 calls per second stays clear of them */
const CALLS_PER_SECOND = 10;

/**
 * Shopee Open Platform v2, the calls this shop needs. Inputs and outputs use
 * Shopee's own fields; modules/channels/shopee translates them.
 */
@Injectable()
export class ShopeeApiClient {
  private readonly limiter = new RateLimiter(CALLS_PER_SECOND);

  constructor(private readonly config: ConfigService<Env, true>) {}

  verifyPush(rawBody: Buffer, authorization: string | undefined): boolean {
    return hasValidShopeePushSignature({
      pushUrl: this.config.get('SHOPEE_PUSH_URL', { infer: true }),
      rawBody,
      authorization,
      partnerKey: this.config.get('SHOPEE_PARTNER_KEY', { infer: true }),
    });
  }

  async getOrderDetail(orderSn: string): Promise<ShopeeOrder | null> {
    const response = await this.call<{ order_list: ShopeeOrder[] }>(
      'GET',
      '/api/v2/order/get_order_detail',
      {
        order_sn_list: orderSn,
        response_optional_fields: 'item_list,total_amount,currency',
      },
    );
    return (
      response.order_list.find((order) => order.order_sn === orderSn) ?? null
    );
  }

  /** Up to 100 unconfirmed pushes of the last 3 days (doc/05 rows 5.9, 5.9a) */
  async getLostPushMessages(): Promise<ShopeeLostPushPage> {
    const response = await this.call<{
      push_message_list: (Omit<ShopeePushMessage, 'data'> & { data: string })[];
      has_next_page: boolean;
      last_message_id: number;
    }>('GET', '/api/v2/push/get_lost_push_message', {}, false);
    return {
      messages: response.push_message_list.map((message) => ({
        ...message,
        data: JSON.parse(message.data) as Record<string, unknown>,
      })),
      hasNextPage: response.has_next_page,
      lastMessageId:
        response.push_message_list.length > 0 ? response.last_message_id : null,
    };
  }

  async confirmConsumedLostPushMessage(lastMessageId: number): Promise<void> {
    await this.call(
      'POST',
      '/api/v2/push/confirm_consumed_lost_push_message',
      { message_id: lastMessageId },
      false,
    );
  }

  async getReturnDetail(returnSn: string): Promise<ShopeeReturn> {
    return this.call<ShopeeReturn>('GET', '/api/v2/returns/get_return_detail', {
      return_sn: returnSn,
    });
  }

  /** One item per call, at most 50 models (doc/05 rows 2.5, 2.6) */
  async updatePrice(itemId: number, prices: ShopeeModelPrice[]): Promise<void> {
    await this.call('POST', '/api/v2/product/update_price', {
      item_id: itemId,
      price_list: prices,
    });
  }

  async getModelPrices(itemId: number): Promise<ShopeeModelPrice[]> {
    const response = await this.call<{
      model: { model_id: number; price_info: { original_price: number }[] }[];
    }>('GET', '/api/v2/product/get_model_list', { item_id: itemId });
    return response.model.map((model) => ({
      model_id: model.model_id,
      original_price: model.price_info[0]?.original_price ?? 0,
    }));
  }

  /** Final income after order-level adjustments (doc/05 row 7.2) */
  async getEscrowAmount(orderSn: string): Promise<string | null> {
    const response = await this.call<{
      order_income: { escrow_amount_after_adjustment?: number };
    }>('GET', '/api/v2/payment/get_escrow_detail', { order_sn: orderSn });
    const amount = response.order_income.escrow_amount_after_adjustment;
    return amount === undefined ? null : String(amount);
  }

  /**
   * Marks the order shipped. eSIMs have no parcel: we use the non-integrated
   * method with our order id as tracking number (doc/05 row 4.5).
   */
  async shipOrder(orderSn: string, trackingNumber: string): Promise<void> {
    await this.call('POST', '/api/v2/logistics/ship_order', {
      order_sn: orderSn,
      non_integrated: { tracking_number: trackingNumber },
    });
  }

  private async call<T>(
    method: 'GET' | 'POST',
    path: string,
    parameters: Record<string, unknown>,
    shopLevel = true,
  ): Promise<T> {
    const partnerId = this.config.get('SHOPEE_PARTNER_ID', { infer: true });
    const shopId = this.config.get('SHOPEE_SHOP_ID', { infer: true });
    const accessToken = this.config.get('SHOPEE_ACCESS_TOKEN', { infer: true });
    const timestamp = Math.floor(Date.now() / 1000);
    const query = new URLSearchParams({
      partner_id: partnerId,
      timestamp: String(timestamp),
      access_token: accessToken,
      shop_id: shopId,
      sign: signShopeeRequest({
        partnerId,
        path,
        timestamp,
        accessToken,
        shopId,
        partnerKey: this.config.get('SHOPEE_PARTNER_KEY', { infer: true }),
      }),
    });
    if (!shopLevel) query.delete('shop_id');
    if (method === 'GET') {
      for (const [key, value] of Object.entries(parameters))
        query.set(key, String(value as string));
    }
    const envelope = await requestJson<ShopeeEnvelope<T>>(
      {
        method,
        url: `${this.config.get('SHOPEE_BASE_URL', { infer: true })}${path}?${query}`,
        body: method === 'POST' ? parameters : undefined,
        timeoutMs: TIMEOUT_MS,
      },
      this.limiter,
    );
    if (envelope.error)
      throw new ShopeeApiError(path, envelope.error, envelope.message ?? '');
    return envelope.response as T;
  }
}
