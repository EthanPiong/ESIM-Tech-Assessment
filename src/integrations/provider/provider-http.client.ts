import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  HttpStatusError,
  HttpTransportError,
  requestJson,
} from '../../common/http/json-http.client.js';
import { RateLimiter } from '../../common/http/rate-limiter.js';
import type { Env } from '../../config/env.schema.js';
import {
  PROVIDER_IN_PROGRESS_SUB_CODE,
  PROVIDER_QPS,
  PROVIDER_RETRYABLE_CODES,
  PROVIDER_SUCCESS_CODE,
  PROVIDER_TOKEN_CODES,
  TOKEN_REFRESH_MARGIN_SECONDS,
} from './provider-api.constants.js';
import {
  InvalidProviderSignatureError,
  type CreateOrderRequest,
  type CreateOrderResult,
  type FindOrderResult,
  type ProviderClient,
  type ProviderWebhookEvent,
} from './provider-client.interface.js';
import { hasValidProviderSignature } from './provider-signature.js';

/** Response envelope of every endpoint (provider-api 1) */
interface Envelope<T> {
  code: string;
  msg?: string;
  subCode?: string;
  subMsg?: string;
  data?: T;
}

interface OrderInfo {
  orderNo: string;
  channelOrderNo: string;
  profileStatus?: string;
  qrCode?: string;
}

/** A call that ended without an answer we can read: timeout, network, 5xx */
const TRANSPORT_FAILURE = 'TIMEOUT';

/**
 * The provider API as documented in provider-api.md. There is no sandbox, so
 * this runs only against mocks in tests; the shape follows the spec.
 */
@Injectable()
export class ProviderHttpClient implements ProviderClient {
  private token: { value: string; expiresAt: number } | undefined;
  private readonly limiters = {
    token: new RateLimiter(PROVIDER_QPS.token),
    create: new RateLimiter(PROVIDER_QPS.create),
    findOrders: new RateLimiter(PROVIDER_QPS.findOrders),
    balance: new RateLimiter(PROVIDER_QPS.balance),
  };

  constructor(private readonly config: ConfigService<Env, true>) {}

  async createOrder(request: CreateOrderRequest): Promise<CreateOrderResult> {
    const retries = this.config.get('PROVIDER_RETRY_COUNT', { infer: true });
    let lastCode = TRANSPORT_FAILURE;
    for (let attempt = 0; attempt <= retries; attempt++) {
      // Same idempotencyKey on every attempt: the provider buys at most one eSIM
      const response = await this.callSafely<{ orderNo: string }>(
        '/eSIMApi/v2/order/create',
        {
          productCode: request.productCode,
          channelOrderNo: request.channelOrderNo,
          idempotencyKey: request.providerKey,
        },
        this.limiters.create,
      );
      if (response === TRANSPORT_FAILURE) continue;
      if (response.code === PROVIDER_SUCCESS_CODE && response.data?.orderNo) {
        return { outcome: 'ACCEPTED', providerRef: response.data.orderNo };
      }
      if (response.subCode === PROVIDER_IN_PROGRESS_SUB_CODE)
        return { outcome: 'IN_PROGRESS' };
      lastCode = response.subCode || response.code;
      if (!PROVIDER_RETRYABLE_CODES.has(response.code)) {
        return { outcome: 'REJECTED', code: lastCode };
      }
    }
    return { outcome: 'RETRYABLE', code: lastCode };
  }

  async findOrder(channelOrderNo: string): Promise<FindOrderResult> {
    const response = await this.call<{ list?: OrderInfo[] }>(
      '/eSIMApi/v2/order/orders',
      { channelOrderNo },
      this.limiters.findOrders,
    );
    this.assertSuccess(response, 'order/orders');
    const order = response.data?.list?.find(
      (item) => item.channelOrderNo === channelOrderNo,
    );
    if (!order) return { found: false };
    const qrCode = order.qrCode || null;
    const profileStatus =
      order.profileStatus === 'failed'
        ? 'failed'
        : qrCode === null
          ? 'ungenerated'
          : 'issued';
    return { found: true, providerRef: order.orderNo, profileStatus, qrCode };
  }

  async getBalance(): Promise<string> {
    const response = await this.call<{
      accountList?: { balance: string; status: string }[];
    }>('/eSIMApi/v2/account/balance', {}, this.limiters.balance);
    this.assertSuccess(response, 'account/balance');
    const account = response.data?.accountList?.find(
      (item) => item.status === 'ENABLE',
    );
    return account?.balance ?? '0';
  }

  parseWebhook(body: unknown): ProviderWebhookEvent {
    const event = body as {
      code?: string;
      data?: {
        eventType?: number;
        idempotencyKey?: string;
        orderInfo?: {
          orderNo?: string;
          channelOrderNo?: string;
          qrCode?: string;
        };
      };
    };
    const secret = this.config.get('PROVIDER_SECRET', { infer: true });
    if (
      typeof body !== 'object' ||
      body === null ||
      !hasValidProviderSignature(body as Record<string, unknown>, secret)
    ) {
      throw new InvalidProviderSignatureError();
    }
    const eventType = Number(event.data?.eventType);
    if (eventType !== 1) return { kind: 'IGNORED', eventType };
    const providerKey = event.data?.idempotencyKey ?? '';
    const orderInfo = event.data?.orderInfo;
    if (
      event.code === PROVIDER_SUCCESS_CODE &&
      orderInfo?.qrCode &&
      orderInfo.orderNo
    ) {
      return {
        kind: 'ISSUED',
        providerKey,
        providerRef: orderInfo.orderNo,
        qrCode: orderInfo.qrCode,
        channelOrderNo: orderInfo.channelOrderNo,
      };
    }
    return { kind: 'ISSUE_FAILED', providerKey, code: event.code ?? 'UNKNOWN' };
  }

  /** Like call(), but a timeout or network error comes back as a value to retry on */
  private async callSafely<T>(
    path: string,
    body: object,
    limiter: RateLimiter,
  ): Promise<Envelope<T> | typeof TRANSPORT_FAILURE> {
    try {
      return await this.call<T>(path, body, limiter);
    } catch (error) {
      if (error instanceof HttpTransportError) return TRANSPORT_FAILURE;
      if (error instanceof HttpStatusError && error.status >= 500)
        return TRANSPORT_FAILURE;
      throw error;
    }
  }

  private async call<T>(
    path: string,
    body: object,
    limiter: RateLimiter,
  ): Promise<Envelope<T>> {
    let response = await this.send<T>(
      path,
      body,
      limiter,
      await this.accessToken(),
    );
    if (PROVIDER_TOKEN_CODES.has(response.code)) {
      // 2003/2004: get a new token once and try again (provider-api 3.1)
      this.token = undefined;
      response = await this.send<T>(
        path,
        body,
        limiter,
        await this.accessToken(),
      );
    }
    return response;
  }

  private send<T>(
    path: string,
    body: object,
    limiter: RateLimiter,
    accessToken: string,
  ): Promise<Envelope<T>> {
    return requestJson<Envelope<T>>(
      {
        method: 'POST',
        url: this.url(path),
        headers: { Authorization: `Bearer ${accessToken}` },
        body,
        timeoutMs: this.config.get('PROVIDER_TIMEOUT_MS', { infer: true }),
      },
      limiter,
    );
  }

  /** Cached for its lifetime (24 h) minus a margin (provider-api 3.1) */
  private async accessToken(): Promise<string> {
    if (this.token && Date.now() < this.token.expiresAt)
      return this.token.value;
    const response = await requestJson<
      Envelope<{ accessToken: string; expires: number }>
    >(
      {
        method: 'POST',
        url: this.url('/oauth/token'),
        body: {
          accountId: this.config.get('PROVIDER_ACCOUNT_ID', { infer: true }),
          secret: this.config.get('PROVIDER_SECRET', { infer: true }),
        },
        timeoutMs: this.config.get('PROVIDER_TIMEOUT_MS', { infer: true }),
      },
      this.limiters.token,
    );
    this.assertSuccess(response, 'oauth/token');
    const { accessToken, expires } = response.data as {
      accessToken: string;
      expires: number;
    };
    this.token = {
      value: accessToken,
      expiresAt: Date.now() + (expires - TOKEN_REFRESH_MARGIN_SECONDS) * 1000,
    };
    return accessToken;
  }

  private assertSuccess(response: Envelope<unknown>, endpoint: string): void {
    if (response.code !== PROVIDER_SUCCESS_CODE) {
      throw new Error(
        `provider ${endpoint} failed: ${response.code} ${response.subCode ?? ''} ${response.msg ?? ''}`.trim(),
      );
    }
  }

  private url(path: string): string {
    return `${this.config.get('PROVIDER_BASE_URL', { infer: true })}${path}`;
  }
}
