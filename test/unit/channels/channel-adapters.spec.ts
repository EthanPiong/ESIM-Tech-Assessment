import { createHmac } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import type { AppLogger } from '../../../src/common/logger/app-logger.service.js';
import type { Env } from '../../../src/config/env.schema.js';
import { LazadaApiClient } from '../../../src/integrations/lazada/lazada-api.client.js';
import { ShopeeApiClient } from '../../../src/integrations/shopee/shopee-api.client.js';
import { type ChannelAdapter } from '../../../src/modules/channels/interfaces/channel-adapter.interface.js';
import { LazadaAdapter } from '../../../src/modules/channels/lazada/lazada.adapter.js';
import { ShopeeAdapter } from '../../../src/modules/channels/shopee/shopee.adapter.js';
import { WebsiteAdapter } from '../../../src/modules/channels/website/website.adapter.js';
import { InvalidPushSignatureError } from '../../../src/modules/channels/exceptions/invalid-push-signature.exception.js';

const settings: Partial<Env> = {
  SHOPEE_PUSH_URL: 'https://shop.example/webhooks/channels/shopee',
  SHOPEE_PARTNER_KEY: 'test-shopee-partner-key',
  SHOPEE_PUSH_DEADLINE_MS: 2500,
  SHOPEE_PARTIAL_REFUND_WHITELIST: false,
  LAZADA_APP_KEY: '100002',
  LAZADA_APP_SECRET: 'test-lazada-app-secret',
  LAZADA_PULL_OVERLAP_MINUTES: 60,
  LAZADA_STARTUP_LOOKBACK_HOURS: 72,
};
const config = { get: (key: keyof Env) => settings[key] } as ConfigService<
  Env,
  true
>;
const logger = { pino: { info: vi.fn() } } as unknown as AppLogger;

function shopee(api: Partial<ShopeeApiClient> = {}) {
  const real = new ShopeeApiClient(config);
  return new ShopeeAdapter(Object.assign(real, api), config, logger);
}
function lazada(api: Partial<LazadaApiClient> = {}) {
  const real = new LazadaApiClient(config);
  return new LazadaAdapter(Object.assign(real, api), config);
}

const shopeeSign = (body: string) =>
  createHmac('sha256', 'test-shopee-partner-key')
    .update(`https://shop.example/webhooks/channels/shopee|${body}`)
    .digest('hex');
const lazadaSign = (body: string) =>
  createHmac('sha256', 'test-lazada-app-secret')
    .update(`100002${body}`)
    .digest('hex');

describe('A1 adapter_parsePush', () => {
  const cases: [string, ChannelAdapter, string, (body: string) => string][] = [
    [
      'SHOPEE',
      shopee(),
      '{"code":3,"data":{"ordersn":"SN1","status":"READY_TO_SHIP"}}',
      shopeeSign,
    ],
    [
      'LAZADA',
      lazada(),
      '{"message_type":0,"data":{"trade_order_id":"LZ1"}}',
      lazadaSign,
    ],
  ];

  it.each(cases)(
    '%s reads a signed order push',
    (_channel, adapter, body, sign) => {
      const events = adapter.parsePush?.(Buffer.from(body), {
        authorization: sign(body),
      });
      expect(events).toEqual([
        { kind: 'ORDER', orderRef: expect.stringMatching(/1$/) },
      ]);
    },
  );

  it.each(cases)('%s rejects a bad signature', (_channel, adapter, body) => {
    expect(() =>
      adapter.parsePush?.(Buffer.from(body), { authorization: '0'.repeat(64) }),
    ).toThrow(InvalidPushSignatureError);
  });

  it('website has no push: the method is absent', () => {
    const website: ChannelAdapter = new WebsiteAdapter(logger);
    expect('parsePush' in website).toBe(false);
  });

  it('reads refund pushes', () => {
    const shopeeBody = '{"code":29,"data":{"return_sn":"R1"}}';
    const lazadaBody = '{"message_type":10,"data":{"reverse_order_id":"RV1"}}';
    expect(
      shopee().parsePush(Buffer.from(shopeeBody), {
        authorization: shopeeSign(shopeeBody),
      }),
    ).toEqual([{ kind: 'REFUND', refundRef: 'R1' }]);
    expect(
      lazada().parsePush(Buffer.from(lazadaBody), {
        authorization: lazadaSign(lazadaBody),
      }),
    ).toEqual([{ kind: 'REFUND', refundRef: 'RV1' }]);
  });
});

describe('A2 adapter_order_toCommonShape', () => {
  it('SHOPEE: a model bought twice is one line with quantity 2 (O5)', async () => {
    const adapter = shopee({
      getOrderDetail: async () => ({
        order_sn: 'SN1',
        order_status: 'READY_TO_SHIP',
        currency: 'MYR',
        total_amount: 52.68,
        create_time: 1_765_800_000,
        item_list: [
          {
            item_id: 9,
            model_id: 91,
            model_quantity_purchased: 2,
            model_discounted_price: 17.28,
          },
          {
            item_id: 9,
            model_id: 92,
            model_quantity_purchased: 1,
            model_discounted_price: 18.12,
          },
        ],
      }),
    });
    expect(await adapter.getOrder('SN1')).toEqual({
      channel: 'SHOPEE',
      channelRef: 'SN1',
      state: 'PAID',
      channelCurrency: 'MYR',
      buyerTotal: '52.68',
      orderTime: new Date(1_765_800_000_000),
      items: [
        {
          channelRef: '9:91',
          variationRef: '91',
          quantity: 2,
          buyerPrice: '17.28',
        },
        {
          channelRef: '9:92',
          variationRef: '92',
          quantity: 1,
          buyerPrice: '18.12',
        },
      ],
    });
  });

  it('LAZADA: two identical items are two lines of one unit (O5)', async () => {
    const adapter = lazada({
      getOrder: async () => ({
        order_id: 7,
        statuses: ['pending'],
        created_at: '2026-12-15T10:00:00+08:00',
        updated_at: '',
      }),
      getOrderItems: async () => [
        {
          order_item_id: 71,
          sku_id: 'S1',
          paid_price: '17.28',
          currency: 'MYR',
          status: 'pending',
        },
        {
          order_item_id: 72,
          sku_id: 'S1',
          paid_price: '17.28',
          currency: 'MYR',
          status: 'pending',
        },
      ],
    });
    const order = await adapter.getOrder('7');
    expect(order).toMatchObject({
      channelRef: '7',
      state: 'PAID',
      buyerTotal: '34.56',
      channelCurrency: 'MYR',
    });
    expect(order?.items).toEqual([
      {
        channelRef: '71',
        variationRef: 'S1',
        quantity: 1,
        buyerPrice: '17.28',
      },
      {
        channelRef: '72',
        variationRef: 'S1',
        quantity: 1,
        buyerPrice: '17.28',
      },
    ]);
  });

  it.each([
    ['UNPAID', 'UNPAID'],
    ['CANCELLED', 'CANCELLED'],
    ['COMPLETED', 'PAID'],
  ])('SHOPEE status %s is %s', async (status, state) => {
    const adapter = shopee({
      getOrderDetail: async () => ({
        order_sn: 'SN',
        order_status: status,
        currency: 'MYR',
        total_amount: 1,
        create_time: 0,
        item_list: [],
      }),
    });
    expect((await adapter.getOrder('SN'))?.state).toBe(state);
  });
});

describe('A5 adapter_toRefund_sumsMatch', () => {
  it('SHOPEE without whitelist spreads the total by item price (R8)', async () => {
    const adapter = shopee({
      getReturnDetail: async () => ({
        return_sn: 'R1',
        order_sn: 'SN1',
        status: 'ACCEPTED',
        currency: 'MYR',
        refund_amount: 10,
        item: [{ item_id: 9, model_id: 91, amount: 3, item_price: 17.28 }],
      }),
    });
    expect(await adapter.getRefund('R1')).toEqual({
      channelRef: 'R1',
      orderRef: 'SN1',
      state: 'ACCEPT',
      lines: [{ orderItemRef: '9:91', units: 3, buyerRefund: '10' }],
    });
  });

  it('SHOPEE lines add up to the refund total across items', async () => {
    const adapter = shopee({
      getReturnDetail: async () => ({
        return_sn: 'R2',
        order_sn: 'SN1',
        status: 'REQUESTED',
        currency: 'MYR',
        refund_amount: 20,
        item: [
          { item_id: 9, model_id: 91, amount: 1, item_price: 10 },
          { item_id: 9, model_id: 92, amount: 1, item_price: 20 },
        ],
      }),
    });
    const refund = await adapter.getRefund('R2');
    expect(refund?.state).toBe('PENDING');
    expect(refund?.lines.map((line) => line.buyerRefund)).toEqual([
      '6.67',
      '13.33',
    ]);
  });

  it('LAZADA converts cents to MYR per line (R7)', async () => {
    const adapter = lazada({
      getReverseOrder: async () => ({
        reverse_order_id: 5,
        trade_order_id: 7,
        request_type: 'ONLY_REFUND',
        reverse_order_lines: [
          {
            trade_order_line_id: 71,
            refund_amount: 1999,
            reverse_status: 'REFUND_SUCCESS',
            is_need_refund: true,
          },
          {
            trade_order_line_id: 72,
            refund_amount: 0,
            reverse_status: 'REQUEST_REJECT',
            is_need_refund: false,
          },
        ],
      }),
    });
    expect(await adapter.getRefund('5')).toEqual({
      channelRef: '5',
      orderRef: '7',
      state: 'ACCEPT',
      lines: [{ orderItemRef: '71', units: 1, buyerRefund: '19.99' }],
    });
  });
});

describe('fetchMissed', () => {
  it('SHOPEE pages through lost pushes and confirms each page with its last id', async () => {
    const pages = [
      {
        messages: [
          { shop_id: 1, code: 3, timestamp: 0, data: { ordersn: 'A' } },
        ],
        hasNextPage: true,
        lastMessageId: 100,
      },
      {
        messages: [
          { shop_id: 1, code: 3, timestamp: 0, data: { ordersn: 'B' } },
        ],
        hasNextPage: false,
        lastMessageId: 150,
      },
    ];
    const confirmed: number[] = [];
    const adapter = shopee({
      getLostPushMessages: async () =>
        pages.shift() ?? {
          messages: [],
          hasNextPage: false,
          lastMessageId: null,
        },
      confirmConsumedLostPushMessage: async (id: number) => {
        confirmed.push(id);
      },
    });
    const seen: string[] = [];
    for await (const batch of adapter.fetchMissed()) {
      seen.push(
        ...batch.events.map((event) =>
          event.kind === 'ORDER' ? event.orderRef : '',
        ),
      );
      expect(confirmed).toHaveLength(seen.length - 1);
      await batch.confirm();
    }
    expect(seen).toEqual(['A', 'B']);
    expect(confirmed).toEqual([100, 150]);
  });

  it('LAZADA O32: looks back 3 days after a restart, then from last success minus 1 hour', async () => {
    const since: Date[] = [];
    const adapter = lazada({
      getOrdersUpdatedAfter: async (after: Date) => {
        since.push(after);
        return [];
      },
    });
    const before = Date.now();
    for await (const batch of adapter.fetchMissed()) await batch.confirm();
    for await (const batch of adapter.fetchMissed()) await batch.confirm();
    expect(before - since[0].getTime()).toBeGreaterThanOrEqual(
      72 * 3_600_000 - 1000,
    );
    expect(before - since[1].getTime()).toBeLessThan(61 * 60_000);
  });

  it('LAZADA keeps the old window when a batch was not confirmed', async () => {
    const since: Date[] = [];
    const adapter = lazada({
      getOrdersUpdatedAfter: async (after: Date, offset: number) => {
        since.push(after);
        return offset === 0
          ? [{ order_id: 1, statuses: [], created_at: '', updated_at: '' }]
          : [];
      },
    });
    for await (const _batch of adapter.fetchMissed()) {
      // processing failed: no confirm
    }
    for await (const batch of adapter.fetchMissed()) await batch.confirm();
    expect(since[1].getTime()).toBeLessThanOrEqual(since[0].getTime() + 1000);
  });
});
