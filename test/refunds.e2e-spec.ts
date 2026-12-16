import request from 'supertest';
import { roundToCurrency, toDecimal } from '../src/common/money/money.js';
import { ProfitRepository } from '../src/modules/profit/profit.repository.js';
import { ProfitService } from '../src/modules/profit/profit.service.js';
import {
  esimsOfOrder,
  postProviderEvent,
  postPush,
} from './support/order-helpers.js';
import {
  clearOrders,
  createTestApp,
  type TestApp,
} from './support/test-app.js';
import {
  ADMIN_KEY,
  ChannelOrders,
  refundAmount,
} from './support/channel-orders.js';

/** Yesterday to tomorrow (UTC), so it always holds today in the shop's time zone */
function aroundToday(): string {
  const day = (offsetDays: number) =>
    new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
  return `from=${day(-1)}&to=${day(1)}`;
}

describe('refunds and profit', () => {
  let test: TestApp;
  let orders: ChannelOrders;
  const server = () => test.app.getHttpServer();

  beforeAll(async () => {
    test = await createTestApp();
    orders = await ChannelOrders.create(test);
  });

  afterAll(async () => {
    await test.app.close();
  });

  beforeEach(async () => {
    await clearOrders(test.prisma);
    test.provider.reset();
    test.lazada.delivered.length = 0;
    test.lazada.reverses.clear();
    test.shopee.returns.clear();
  });

  const cases = [
    {
      name: 'R1 before activation',
      units: 1,
      buyerRefund: 'FULL',
      providerRefund: 'COST',
    },
    {
      name: 'R2 after some days of use',
      units: 1,
      buyerRefund: 'HALF',
      providerRefund: 'HALF_COST',
    },
    {
      name: 'R3 one of three',
      units: 3,
      buyerRefund: 'FULL',
      providerRefund: 'HALF_COST',
    },
  ] as const;
  const combinations = cases.flatMap((refundCase) =>
    (['WEBSITE', 'SHOPEE', 'LAZADA'] as const).map((channel) => ({
      ...refundCase,
      channel,
    })),
  );

  it.each(combinations)(
    'R11 $name on $channel: eSIM states, refund amounts and exact profit (F4)',
    async (combination) => {
      const placed = await orders.placeOrder(
        combination.channel,
        combination.units,
      );
      const item = await test.prisma.orderItem.findFirstOrThrow({
        where: { orderId: placed.orderId },
      });
      const order = await test.prisma.order.findUniqueOrThrow({
        where: { id: placed.orderId },
      });
      const buyerRefund = refundAmount(
        item.buyerPrice,
        combination.buyerRefund,
        'MYR',
      );
      const providerRefund = refundAmount(
        item.providerCost,
        combination.providerRefund,
        'USD',
      );

      await orders.refundFirstEsim(placed, buyerRefund);
      await test.settle();

      const esims = await esimsOfOrder(test, placed.orderId);
      expect(esims.map((esim) => esim.status)).toEqual([
        'VOID',
        ...Array(combination.units - 1).fill('COMPLETE'),
      ]);
      const refundItem = await test.prisma.refundItem.findFirstOrThrow({
        where: { esimId: esims[0].id },
      });
      expect(refundItem.buyerRefund.toFixed(2)).toBe(
        toDecimal(buyerRefund).toFixed(2),
      );
      expect(refundItem.providerRefund).toBeNull();

      // Before the provider credit is entered, profit is not final (R9)
      const pending = await request(server())
        .get(`/orders/${placed.orderId}/profit`)
        .set('x-admin-key', ADMIN_KEY)
        .expect(200);
      expect(pending.body.final).toBe(false);

      await request(server())
        .put(`/admin/refund-items/${refundItem.id}/provider-refund`)
        .set('x-admin-key', ADMIN_KEY)
        .send({ providerRefund })
        .expect(204);
      const stored = await test.prisma.refundItem.findUniqueOrThrow({
        where: { id: refundItem.id },
      });
      expect(stored.providerRefund?.toFixed()).toBe(
        toDecimal(providerRefund).toFixed(),
      );

      // R5 / R3: the refunded eSIM hides its QR code, the others still show theirs
      const view = await request(server())
        .get(`/orders/${placed.orderId}`)
        .expect(200);
      const shown = view.body.items.flatMap(
        (line: { esims: { qrCode: string | null }[] }) => line.esims,
      );
      expect(
        shown.map((esim: { qrCode: string | null }) => esim.qrCode !== null),
      ).toEqual([false, ...Array(combination.units - 1).fill(true)]);

      const rate = order.exchangeRate;
      const revenue = order.buyerTotal.minus(buyerRefund);
      const cost = roundToCurrency(
        item.providerCost.times(combination.units).times(rate),
        'MYR',
      );
      const credit = roundToCurrency(
        toDecimal(providerRefund).times(rate),
        'MYR',
      );
      const profit = await request(server())
        .get(`/orders/${placed.orderId}/profit`)
        .set('x-admin-key', ADMIN_KEY)
        .expect(200);
      expect(profit.body).toMatchObject({
        channelCurrency: 'MYR',
        providerCurrency: 'USD',
        exchangeRate: '4',
        revenue: {
          source: 'BUYER_TOTAL',
          amount: roundToCurrency(revenue, 'MYR').toFixed(),
        },
        providerCostConverted: cost.toFixed(),
        providerRefundConverted: credit.toFixed(),
        profit: roundToCurrency(revenue, 'MYR')
          .minus(cost)
          .plus(credit)
          .toFixed(),
        final: true,
      });
    },
  );

  it('R13 the list of refunds awaiting the provider credit shows at most 100', async () => {
    const placed = await orders.placeOrder('SHOPEE', 101, false);
    await test.prisma.esim.updateMany({
      where: { orderItem: { orderId: placed.orderId } },
      data: { qrCode: 'LPA:1$test$R13' },
    });
    const refund = await test.prisma.refund.create({
      data: { orderId: placed.orderId, channelRef: 'RV-R13', status: 'ACCEPT' },
    });
    await test.prisma.refundItem.createMany({
      data: (await esimsOfOrder(test, placed.orderId)).map((esim) => ({
        refundId: refund.id,
        esimId: esim.id,
        active: true,
        buyerRefund: '1.00',
      })),
    });

    const list = await request(server())
      .get('/admin/refund-items/awaiting-provider-refund')
      .set('x-admin-key', ADMIN_KEY)
      .expect(200);
    expect(list.body).toHaveLength(100);
  }, 60_000);

  it('R12 the provider credit is any amount from 0 up to what the eSIM cost', async () => {
    const creditFor = async (issue: boolean) => {
      const placed = await orders.placeOrder('WEBSITE', 1, issue);
      await orders.refundFirstEsim(placed, placed.variation.buyerPrice);
      await test.settle();
      const [esim] = await esimsOfOrder(test, placed.orderId);
      const item = await test.prisma.orderItem.findFirstOrThrow({
        where: { orderId: placed.orderId },
      });
      const refundItem = await test.prisma.refundItem.findFirstOrThrow({
        where: { esimId: esim.id },
      });
      const send = (providerRefund: string) =>
        request(server())
          .put(`/admin/refund-items/${refundItem.id}/provider-refund`)
          .set('x-admin-key', ADMIN_KEY)
          .send({ providerRefund });
      return {
        cost: item.providerCost,
        orderId: placed.orderId,
        refundItemId: refundItem.id,
        send,
      };
    };

    const awaiting = async (orderId: string) => {
      const list = await request(server())
        .get('/admin/refund-items/awaiting-provider-refund')
        .set('x-admin-key', ADMIN_KEY)
        .expect(200);
      return list.body.filter(
        (row: { orderId: string }) => row.orderId === orderId,
      );
    };

    const issued = await creditFor(true);
    // Listed for the admin until the amount is entered
    expect(await awaiting(issued.orderId)).toEqual([
      expect.objectContaining({
        refundItemId: issued.refundItemId,
        providerCost: issued.cost.toFixed(),
      }),
    ]);
    const above = await issued.send(issued.cost.plus('0.01').toFixed());
    expect(above.status).toBe(400);
    expect(above.body.message).toContain('at most what it charged');
    await issued.send('0.50').expect(204);
    await issued.send(issued.cost.toFixed()).expect(204);
    expect(await awaiting(issued.orderId)).toEqual([]);

    // Refunded before the provider issued it: the provider charged nothing
    const notIssued = await creditFor(false);
    expect((await notIssued.send('1.00')).status).toBe(400);
    await notIssued.send('0').expect(204);
  });

  it('profit is admin only', async () => {
    const placed = await orders.placeOrder('WEBSITE', 1, false);
    await request(server()).get(`/orders/${placed.orderId}/profit`).expect(401);
  });

  it('R4 refund_lateIssueAfterRefund: the QR code is kept, never delivered', async () => {
    const placed = await orders.placeOrder('LAZADA', 1, false);
    await orders.refundFirstEsim(placed, '17.28', 'PENDING');
    const [esim] = await esimsOfOrder(test, placed.orderId);
    await postProviderEvent(test, test.provider.issue(esim.id));
    await test.settle();
    expect(test.lazada.delivered).toHaveLength(0);

    test.lazada.reverses.forEach(
      (reverse) =>
        (reverse.reverse_order_lines[0].reverse_status = 'REFUND_SUCCESS'),
    );
    const [reverseRef] = [...test.lazada.reverses.keys()];
    await postPush(
      test,
      'lazada',
      test.lazada.signedPush({
        message_type: 10,
        data: { reverse_order_id: reverseRef },
      }),
    ).expect(200);
    await test.settle();
    const [after] = await esimsOfOrder(test, placed.orderId);
    expect(after.status).toBe('VOID');
    expect(after.qrCode).not.toBeNull();
    expect(test.lazada.delivered).toHaveLength(0);
  });

  it('a refund still waiting for the channel takes nothing off the profit', async () => {
    const placed = await orders.placeOrder('LAZADA', 1);
    const profits = test.get(ProfitService);
    const before = await profits.orderProfit(placed.orderId);
    await orders.refundFirstEsim(placed, '17.28', 'PENDING');
    const pending = await profits.orderProfit(placed.orderId);
    expect(pending.buyerRefunds).toBe('0');
    expect(pending.profit).toBe(before.profit);
  });

  it('R10 refund_reject_resumesDelivery: rejected refund, the eSIM is delivered', async () => {
    const placed = await orders.placeOrder('LAZADA', 1, false);
    const refundRef = await orders.refundFirstEsim(placed, '17.28', 'PENDING');
    const [esim] = await esimsOfOrder(test, placed.orderId);
    await postProviderEvent(test, test.provider.issue(esim.id));
    await test.settle();
    expect(test.lazada.delivered).toHaveLength(0);

    test.lazada.reverses.get(
      refundRef.slice(1),
    )!.reverse_order_lines[0].reverse_status = 'REQUEST_REJECT';
    await postPush(
      test,
      'lazada',
      test.lazada.signedPush({
        message_type: 10,
        data: { reverse_order_id: refundRef.slice(1) },
      }),
    ).expect(200);
    await test.settle();
    expect((await esimsOfOrder(test, placed.orderId))[0].status).toBe(
      'COMPLETE',
    );
    expect(test.lazada.delivered).toHaveLength(1);
    expect((await test.prisma.refundItem.findFirstOrThrow()).active).toBe(
      false,
    );
  });

  it('O26 low balance: an eSIM with a pending refund is not counted in the balance needed', async () => {
    test.provider.nextCreateResults.push({ outcome: 'REJECTED', code: '4010' });
    const placed = await orders.placeOrder('LAZADA', 2, false);
    await orders.refundFirstEsim(
      placed,
      placed.variation.buyerPrice,
      'PENDING',
    );
    const item = await test.prisma.orderItem.findFirstOrThrow({
      where: { orderId: placed.orderId },
    });
    const { EsimSyncService } =
      await import('../src/modules/esim/esim-sync.service.js');
    // Enough for the one eSIM still wanted, not for both
    test.provider.balance = item.providerCost.toFixed(2);
    const callsBefore = test.provider.createCalls.length;
    await test.get(EsimSyncService).sweep(new Date(Date.now() + 10 * 60_000));
    const refunded = await test.prisma.refundItem.findFirstOrThrow({
      where: { active: true },
    });
    const bought = test.provider.createCalls.slice(callsBefore);
    expect(bought).toHaveLength(1);
    expect(bought[0].channelOrderNo).not.toBe(refunded.esimId);
  });

  it('O26 low balance: a waiting eSIM with a pending refund adds nothing to the balance needed', async () => {
    test.provider.nextCreateResults.push({ outcome: 'REJECTED', code: '4010' });
    const lowBalance = await orders.placeOrder('LAZADA', 1, false);
    // Bought while paused, so it waits; then the buyer asks for a refund
    const refunded = await orders.placeOrder('LAZADA', 1, false);
    await orders.refundFirstEsim(
      refunded,
      refunded.variation.buyerPrice,
      'PENDING',
    );
    const item = await test.prisma.orderItem.findFirstOrThrow({
      where: { orderId: lowBalance.orderId },
    });
    const { EsimSyncService } =
      await import('../src/modules/esim/esim-sync.service.js');
    test.provider.balance = item.providerCost.toFixed(2);
    const callsBefore = test.provider.createCalls.length;
    await test.get(EsimSyncService).sweep(new Date(Date.now() + 10 * 60_000));
    const [wanted] = await esimsOfOrder(test, lowBalance.orderId);
    expect(
      test.provider.createCalls
        .slice(callsBefore)
        .map((call) => call.channelOrderNo),
    ).toEqual([wanted.id]);
  });

  it('a 1-unit Shopee return takes the eSIM the buyer never got, not a delivered one', async () => {
    test.provider.nextCreateResults.push({ outcome: 'REJECTED', code: '5044' });
    const placed = await orders.placeOrder('SHOPEE', 3, false);
    const [failed, ...bought] = await esimsOfOrder(test, placed.orderId);
    expect(failed).toMatchObject({ status: 'FAILURE', failureReason: '5044' });
    for (const esim of bought) {
      await postProviderEvent(test, test.provider.issue(esim.id)).expect(200);
    }
    await test.settle();
    await orders.refundFirstEsim(placed, placed.variation.buyerPrice);
    await test.settle();
    const statusById = new Map(
      (await esimsOfOrder(test, placed.orderId)).map((esim) => [
        esim.id,
        esim.status,
      ]),
    );
    expect(statusById.get(failed.id)).toBe('VOID');
    expect(bought.map((esim) => statusById.get(esim.id))).toEqual([
      'COMPLETE',
      'COMPLETE',
    ]);
  });

  it('a pending refund stops buying; accepted, the eSIM is VOID with no cost', async () => {
    test.provider.nextCreateResults.push({ outcome: 'REJECTED', code: '5044' });
    const placed = await orders.placeOrder('LAZADA', 1, false);
    await orders.refundFirstEsim(
      placed,
      placed.variation.buyerPrice,
      'PENDING',
    );
    const { EsimSyncService } =
      await import('../src/modules/esim/esim-sync.service.js');
    await test.get(EsimSyncService).sweep(new Date(Date.now() + 10 * 60_000));
    expect(test.provider.createCalls).toHaveLength(1);

    test.lazada.reverses.forEach(
      (reverse) =>
        (reverse.reverse_order_lines[0].reverse_status = 'REFUND_SUCCESS'),
    );
    const [reverseRef] = [...test.lazada.reverses.keys()];
    await postPush(
      test,
      'lazada',
      test.lazada.signedPush({
        message_type: 10,
        data: { reverse_order_id: reverseRef },
      }),
    ).expect(200);
    await test.settle();
    const profit = await test.get(ProfitService).orderProfit(placed.orderId);
    expect(profit).toMatchObject({
      providerCost: '0',
      profit: '0',
      final: true,
    });
  });

  it('O27 retryVsRefund_race: retry and refund at once never deliver; cost only when bought', async () => {
    const { EsimSyncService } =
      await import('../src/modules/esim/esim-sync.service.js');
    for (let round = 0; round < 3; round++) {
      await clearOrders(test.prisma);
      test.provider.reset();
      test.lazada.reverses.clear();
      test.lazada.delivered.length = 0;
      test.provider.nextCreateResults.push({
        outcome: 'REJECTED',
        code: '5044',
      });
      const placed = await orders.placeOrder('LAZADA', 1, false);

      const [, refundRef] = await Promise.all([
        test.get(EsimSyncService).sweep(new Date(Date.now() + 6 * 60_000)),
        orders.refundFirstEsim(placed, '17.28', 'PENDING'),
      ]);
      await test.settle();
      const [esim] = await esimsOfOrder(test, placed.orderId);
      const bought = test.provider.createCalls.length === 2;
      if (bought) await postProviderEvent(test, test.provider.issue(esim.id));
      await test.settle();
      expect(test.lazada.delivered).toHaveLength(0);

      test.lazada.reverses.get(
        refundRef.slice(1),
      )!.reverse_order_lines[0].reverse_status = 'REFUND_SUCCESS';
      await postPush(
        test,
        'lazada',
        test.lazada.signedPush({
          message_type: 10,
          data: { reverse_order_id: refundRef.slice(1) },
        }),
      ).expect(200);
      await test.settle();
      const [after] = await esimsOfOrder(test, placed.orderId);
      expect(after.status).toBe('VOID');
      expect(test.lazada.delivered).toHaveLength(0);
      const profit = await test.get(ProfitService).orderProfit(placed.orderId);
      const item = await test.prisma.orderItem.findFirstOrThrow({
        where: { orderId: placed.orderId },
      });
      expect(profit.providerCost).toBe(
        bought ? item.providerCost.toFixed() : '0',
      );
    }
  });

  it('R6 a website refund that names one eSIM twice is refused', async () => {
    const placed = await orders.placeOrder('WEBSITE', 1);
    const [esim] = await esimsOfOrder(test, placed.orderId);
    await request(server())
      .post(`/orders/${placed.orderRef}/refunds`)
      .set('x-admin-key', ADMIN_KEY)
      .send({
        refundRef: 'RF-R6-TWICE',
        items: [
          { esimId: esim.id, buyerRefund: '1.00' },
          { esimId: esim.id, buyerRefund: '1.00' },
        ],
      })
      .expect(400);
    expect(await test.prisma.refund.count()).toBe(0);
  });

  it('R6 the same refund twice is one refund; a second refund of a refunded eSIM is refused', async () => {
    const placed = await orders.placeOrder('SHOPEE', 1);
    const refundRef = await orders.refundFirstEsim(placed, '17.28');
    await postPush(
      test,
      'shopee',
      test.shopee.signedPush({
        shop_id: 200001,
        code: 29,
        timestamp: 0,
        data: { return_sn: refundRef },
      }),
    ).expect(200);
    expect(await test.prisma.refund.count()).toBe(1);
    expect(await test.prisma.refundItem.count()).toBe(1);

    const website = await orders.placeOrder('WEBSITE', 1);
    const [esim] = await esimsOfOrder(test, website.orderId);
    const send = (refundRef: string, buyerRefund: string) =>
      request(server())
        .post(`/orders/${website.orderRef}/refunds`)
        .set('x-admin-key', ADMIN_KEY)
        .send({ refundRef, items: [{ esimId: esim.id, buyerRefund }] });
    await send('W-1', '1.00').expect(201);
    await send('W-2', '1.00').expect(400);
    // More than the eSIM's price is refused
    const other = await orders.placeOrder('WEBSITE', 1);
    const [otherEsim] = await esimsOfOrder(test, other.orderId);
    await request(server())
      .post(`/orders/${other.orderRef}/refunds`)
      .set('x-admin-key', ADMIN_KEY)
      .send({
        refundRef: 'W-3',
        items: [{ esimId: otherEsim.id, buyerRefund: '999.00' }],
      })
      .expect(400);
  });

  it('R8 shopeeNonWhitelist_allocation: 10.00 over 3 eSIMs is 3.33 + 3.33 + 3.34', async () => {
    const placed = await orders.placeOrder('SHOPEE', 3);
    test.shopee.returns.set('R-R8', {
      return_sn: 'R-R8',
      order_sn: placed.orderRef,
      status: 'ACCEPTED',
      currency: 'MYR',
      refund_amount: 10,
      item: [
        {
          item_id: Number(placed.variation.listingRef),
          model_id: Number(placed.variation.variationRef),
          amount: 3,
          item_price: Number(placed.variation.buyerPrice),
        },
      ],
    });
    await postPush(
      test,
      'shopee',
      test.shopee.signedPush({
        shop_id: 200001,
        code: 29,
        timestamp: 0,
        data: { return_sn: 'R-R8' },
      }),
    ).expect(200);
    const amounts = (await test.prisma.refundItem.findMany())
      .map((item) => item.buyerRefund.toFixed(2))
      .sort();
    expect(amounts).toEqual(['3.33', '3.33', '3.34']);
  });

  it('a refund for an order we do not have yet is answered non-2xx, so it comes again', async () => {
    test.shopee.returns.set('R-EARLY', {
      return_sn: 'R-EARLY',
      order_sn: 'NOT-YET',
      status: 'REQUESTED',
      currency: 'MYR',
      refund_amount: 1,
      item: [],
    });
    await postPush(
      test,
      'shopee',
      test.shopee.signedPush({
        shop_id: 200001,
        code: 29,
        timestamp: 0,
        data: { return_sn: 'R-EARLY' },
      }),
    ).expect(503);
  });

  it('F1 / F5 a settled order uses the payout; reading the settlement twice changes nothing', async () => {
    const placed = await orders.placeOrder('SHOPEE', 1);
    test.shopee.escrow.set(placed.orderRef, '15.50');
    const profits = test.get(ProfitService);
    expect(await profits.refreshPayouts()).toMatchObject({ settled: 1 });
    await test.prisma.order.update({
      where: { id: placed.orderId },
      data: { channelPayout: null },
    });
    await profits.refreshPayouts();
    const order = await test.prisma.order.findUniqueOrThrow({
      where: { id: placed.orderId },
    });
    expect(order.channelPayout?.toFixed(2)).toBe('15.50');
    const profit = await profits.orderProfit(placed.orderId);
    expect(profit.revenue).toEqual({
      source: 'CHANNEL_PAYOUT',
      amount: '15.5',
    });
  });

  it('F7 report dates are shop days: an order at 03:00 Kuala Lumpur time on 1 Dec is in the 1 Dec report', async () => {
    const placed = await orders.placeOrder('WEBSITE', 1);
    // 03:00 on 1 Dec in Kuala Lumpur (UTC+8) is still 30 Nov in UTC
    await test.prisma.order.update({
      where: { id: placed.orderId },
      data: { orderTime: new Date('2026-11-30T19:00:00Z') },
    });
    const report = (query: string) =>
      request(server())
        .get(`/reports/profit?${query}`)
        .set('x-admin-key', ADMIN_KEY)
        .expect(200);
    const first = await report('from=2026-12-01&to=2026-12-01');
    expect(first.body).toEqual([
      expect.objectContaining({ day: '2026-12-01', orders: 1 }),
    ]);
    const before = await report('from=2026-11-30&to=2026-11-30');
    expect(before.body).toEqual([]);
  });

  it('F5 a refund accepted after the payout was read: the payout is read again, so the refund is not missed', async () => {
    const placed = await orders.placeOrder('SHOPEE', 1);
    const profits = test.get(ProfitService);
    test.shopee.escrow.set(placed.orderRef, '15.50');
    await profits.refreshPayouts();
    expect((await profits.orderProfit(placed.orderId)).revenue).toEqual({
      source: 'CHANNEL_PAYOUT',
      amount: '15.5',
    });

    await orders.refundFirstEsim(placed, placed.variation.buyerPrice);
    // Until Shopee settles again, profit is buyer total minus the refund
    expect((await profits.orderProfit(placed.orderId)).revenue).toEqual({
      source: 'BUYER_TOTAL',
      amount: '0',
    });
    test.shopee.escrow.set(placed.orderRef, '0');
    await profits.refreshPayouts();
    expect((await profits.orderProfit(placed.orderId)).revenue).toEqual({
      source: 'CHANNEL_PAYOUT',
      amount: '0',
    });
  });

  it('F8 the report needs both dates, from not after to, and at most 92 days', async () => {
    const status = async (query: string) =>
      (
        await request(server())
          .get(`/reports/profit${query}`)
          .set('x-admin-key', ADMIN_KEY)
      ).status;
    expect(await status('')).toBe(400);
    expect(await status('?from=2026-12-01')).toBe(400);
    expect(await status('?from=2026-12-02&to=2026-12-01')).toBe(400);
    expect(await status('?from=2026-07-01&to=2026-09-30')).toBe(200);
    expect(await status('?from=2026-07-01&to=2026-10-01')).toBe(400);
  });

  it('F9 the report reads one shop day at a time, never the whole range at once', async () => {
    const findOrders = vi.spyOn(test.get(ProfitRepository), 'findOrders');
    await test.get(ProfitService).report('2026-12-01', '2026-12-03');
    const days = findOrders.mock.calls.map(([from, to]) => [
      from!.toISOString(),
      to!.toISOString(),
    ]);
    findOrders.mockRestore();
    // Shop days in Kuala Lumpur (UTC+8) start at 16:00 UTC the day before
    expect(days).toEqual([
      ['2026-11-30T16:00:00.000Z', '2026-12-01T16:00:00.000Z'],
      ['2026-12-01T16:00:00.000Z', '2026-12-02T16:00:00.000Z'],
      ['2026-12-02T16:00:00.000Z', '2026-12-03T16:00:00.000Z'],
    ]);
  });

  it('F6 the report groups by day, channel and destination', async () => {
    await orders.placeOrder('SHOPEE', 2);
    await orders.placeOrder('LAZADA', 1);
    const response = await request(server())
      .get(`/reports/profit?${aroundToday()}`)
      .set('x-admin-key', ADMIN_KEY)
      .expect(200);
    expect(
      response.body.map((row: { channel: string; esimsSold: number }) => [
        row.channel,
        row.esimsSold,
      ]),
    ).toEqual([
      ['LAZADA', 1],
      ['SHOPEE', 2],
    ]);
  });
});
