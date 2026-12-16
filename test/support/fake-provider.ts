import { ProviderHttpClient } from '../../src/integrations/provider/provider-http.client.js';
import type {
  CreateOrderRequest,
  CreateOrderResult,
  FindOrderResult,
} from '../../src/integrations/provider/provider-client.interface.js';
import { signedProviderEvent } from './provider-signer.js';

export const TEST_PROVIDER_SECRET = 'test-provider-secret';

interface ProviderOrder {
  providerRef: string;
  providerKey: string;
  profileStatus: 'ungenerated' | 'failed' | 'issued';
  qrCode: string | null;
}

/**
 * The provider for tests and scenario scripts: keeps orders in memory and
 * behaves like provider-api (one order per idempotencyKey). The real
 * webhook signature check stays in place: events are signed by the
 * independent signer in provider-signer.ts.
 */
export class FakeProvider extends ProviderHttpClient {
  readonly createCalls: CreateOrderRequest[] = [];
  /** channelOrderNo -> order */
  readonly orders = new Map<string, ProviderOrder>();
  balance = '1000.00';
  /** Next answers to order/create, used first to last; then ACCEPTED */
  readonly nextCreateResults: CreateOrderResult[] = [];
  /** Runs after the order exists and before order/create answers (O8) */
  beforeCreateAnswer: ((channelOrderNo: string) => Promise<void>) | undefined;
  private sequence = 0;

  reset(): void {
    this.createCalls.length = 0;
    this.orders.clear();
    this.nextCreateResults.length = 0;
    this.balance = '1000.00';
    this.beforeCreateAnswer = undefined;
  }

  override async createOrder(
    request: CreateOrderRequest,
  ): Promise<CreateOrderResult> {
    this.createCalls.push(request);
    const planned = this.nextCreateResults.shift();
    if (planned && planned.outcome !== 'ACCEPTED') return planned;
    const known = [...this.orders.values()].find(
      (order) => order.providerKey === request.providerKey,
    );
    if (known) return { outcome: 'ACCEPTED', providerRef: known.providerRef };
    const providerRef = `PV${String(++this.sequence).padStart(8, '0')}`;
    this.orders.set(request.channelOrderNo, {
      providerRef,
      providerKey: request.providerKey,
      profileStatus: 'ungenerated',
      qrCode: null,
    });
    await this.beforeCreateAnswer?.(request.channelOrderNo);
    return { outcome: 'ACCEPTED', providerRef };
  }

  override async findOrder(channelOrderNo: string): Promise<FindOrderResult> {
    const order = this.orders.get(channelOrderNo);
    if (!order) return { found: false };
    return {
      found: true,
      providerRef: order.providerRef,
      profileStatus: order.profileStatus,
      qrCode: order.qrCode,
    };
  }

  override async getBalance(): Promise<string> {
    return this.balance;
  }

  /** Marks the eSIM issued and returns the signed eventType 1 body the provider would POST */
  issue(channelOrderNo: string): Record<string, unknown> {
    const order = this.mustFind(channelOrderNo);
    order.profileStatus = 'issued';
    order.qrCode = `LPA:1$rsp.provider.example$${order.providerRef}`;
    return signedProviderEvent(
      {
        code: '0000',
        msg: 'success',
        timestamp: '2026-12-15T10:00:00Z',
        data: {
          eventType: 1,
          businessType: 'ESIM',
          idempotencyKey: order.providerKey,
          orderInfo: {
            orderNo: order.providerRef,
            channelOrderNo,
            qrCode: order.qrCode,
          },
        },
      },
      TEST_PROVIDER_SECRET,
    );
  }

  /** A failed issue, e.g. 5044 (no card available) */
  fail(channelOrderNo: string, code: string): Record<string, unknown> {
    const order = this.mustFind(channelOrderNo);
    order.profileStatus = 'failed';
    return signedProviderEvent(
      {
        code,
        msg: 'failed',
        timestamp: '2026-12-15T10:00:00Z',
        data: {
          eventType: 1,
          businessType: 'ESIM',
          idempotencyKey: order.providerKey,
          orderInfo: { channelOrderNo },
        },
      },
      TEST_PROVIDER_SECRET,
    );
  }

  private mustFind(channelOrderNo: string): ProviderOrder {
    const order = this.orders.get(channelOrderNo);
    if (!order) throw new Error(`fake provider has no order ${channelOrderNo}`);
    return order;
  }
}
