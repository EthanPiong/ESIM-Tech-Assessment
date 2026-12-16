import request from 'supertest';
import { ChannelPollService } from '../src/modules/channel-events/channel-poll.service.js';
import {
  addLazadaOrder,
  addShopeeOrder,
  esimsOfOrder,
  findOrder,
  newRequestId,
  postPush,
  postWebsiteOrder,
  shopeeOrderPush,
  soldVariations,
  type SoldVariation,
} from './support/order-helpers.js';
import {
  clearOrders,
  createTestApp,
  type TestApp,
} from './support/test-app.js';

describe('order intake', () => {
  let test: TestApp;
  let website: SoldVariation[];
  let shopee: SoldVariation[];
  let lazada: SoldVariation[];

  beforeAll(async () => {
    test = await createTestApp();
    website = await soldVariations(test, 'WEBSITE', 2);
    shopee = await soldVariations(test, 'SHOPEE', 2);
    lazada = await soldVariations(test, 'LAZADA', 2);
  });

  afterAll(async () => {
    await test.app.close();
  });

  beforeEach(async () => {
    await clearOrders(test.prisma);
    test.provider.createCalls.length = 0;
    test.provider.orders.clear();
    test.shopee.orders.clear();
    test.shopee.lostPushes.length = 0;
    test.shopee.confirmed.length = 0;
    test.lazada.orders.clear();
  });

  describe('O3 websiteOrder_requestId', () => {
    it('three clicks with one requestId make one order', async () => {
      const requestId = await newRequestId(test);
      const body = {
        requestId,
        items: [{ variationRef: website[0].variationRef, quantity: 1 }],
      };
      const answers = [];
      for (let click = 0; click < 3; click++)
        answers.push((await postWebsiteOrder(test, body).expect(201)).body);
      await test.settle();

      expect(new Set(answers.map((answer) => answer.orderId)).size).toBe(1);
      expect(answers.map((answer) => answer.created)).toEqual([
        true,
        false,
        false,
      ]);
      expect(await test.prisma.order.count()).toBe(1);
      expect(test.provider.createCalls).toHaveLength(1);
    });

    it('an order line with a field the API does not know is 400, and no order is made', async () => {
      const requestId = await newRequestId(test);
      await request(test.app.getHttpServer())
        .post('/orders')
        .send({
          requestId,
          email: 'buyer@example.com',
          items: [
            {
              variationRef: website[0].variationRef,
              quantity: 1,
              price: '0.01',
            },
          ],
        })
        .expect(400);
      expect(await test.prisma.order.count()).toBe(0);
    });

    it('the same requestId with other content is 409', async () => {
      const requestId = await newRequestId(test);
      await postWebsiteOrder(test, {
        requestId,
        items: [{ variationRef: website[0].variationRef, quantity: 1 }],
      }).expect(201);
      await postWebsiteOrder(test, {
        requestId,
        items: [{ variationRef: website[0].variationRef, quantity: 2 }],
      }).expect(409);
      await test.settle();
    });

    it('a requestId we did not sign is 400 and stores nothing', async () => {
      await postWebsiteOrder(test, {
        requestId: `00000000-0000-7000-8000-000000000000.${'0'.repeat(32)}`,
        items: [{ variationRef: website[0].variationRef, quantity: 1 }],
      }).expect(400);
      expect(await test.prisma.order.count()).toBe(0);
    });

    it('prices the order from the catalogue, not from the request', async () => {
      const requestId = await newRequestId(test);
      const answer = await postWebsiteOrder(test, {
        requestId,
        items: [{ variationRef: website[0].variationRef, quantity: 2 }],
      }).expect(201);
      await test.settle();
      const order = await test.prisma.order.findUniqueOrThrow({
        where: { id: answer.body.orderId },
        include: { items: true },
      });
      expect(order.channelCurrency).toBe('MYR');
      expect(order.buyerTotal.toFixed()).toBe(
        order.items[0].buyerPrice.times(2).toFixed(),
      );
      expect(order.exchangeRate.toFixed()).toBe('4');
    });
  });

  it('O4 multiItem_multiQty: quantities 2 and 3 make 5 eSIMs, also when stored twice', async () => {
    addShopeeOrder(test, 'SN-O4', 'READY_TO_SHIP', [
      [shopee[0], 2],
      [shopee[1], 3],
    ]);
    await postPush(
      test,
      'shopee',
      shopeeOrderPush(test, 'SN-O4', 'READY_TO_SHIP'),
    ).expect(200);
    await postPush(
      test,
      'shopee',
      shopeeOrderPush(test, 'SN-O4', 'READY_TO_SHIP'),
    ).expect(200);
    await test.settle();

    const order = await findOrder(test, 'SHOPEE', 'SN-O4');
    const esims = await esimsOfOrder(test, order!.id);
    expect(esims).toHaveLength(5);
    expect(
      esims.map((esim) => esim.seq).sort((left, right) => left - right),
    ).toEqual([1, 1, 2, 2, 3]);
    expect(new Set(esims.map((esim) => esim.providerKey)).size).toBe(5);
  });

  it('O1 channelPush_duplicate: the same push twice buys each eSIM once', async () => {
    addShopeeOrder(test, 'SN-O1', 'READY_TO_SHIP', [[shopee[0], 1]]);
    const push = shopeeOrderPush(test, 'SN-O1', 'READY_TO_SHIP');
    await Promise.all([
      postPush(test, 'shopee', push),
      postPush(test, 'shopee', push),
    ]);
    await test.settle();
    expect(await test.prisma.order.count()).toBe(1);
    expect(test.provider.createCalls).toHaveLength(1);
  });

  it('O2 shopeePush_statusSequence: UNPAID waits, READY_TO_SHIP starts buying', async () => {
    addShopeeOrder(test, 'SN-O2', 'UNPAID', [[shopee[0], 1]]);
    await postPush(
      test,
      'shopee',
      shopeeOrderPush(test, 'SN-O2', 'UNPAID'),
    ).expect(200);
    await test.settle();
    expect((await findOrder(test, 'SHOPEE', 'SN-O2'))?.status).toBe('PENDING');
    expect(test.provider.createCalls).toHaveLength(0);

    test.shopee.orders.get('SN-O2')!.order_status = 'READY_TO_SHIP';
    await postPush(
      test,
      'shopee',
      shopeeOrderPush(test, 'SN-O2', 'READY_TO_SHIP'),
    ).expect(200);
    await test.settle();
    expect((await findOrder(test, 'SHOPEE', 'SN-O2'))?.status).toBe(
      'PROCESSING',
    );
    expect(test.provider.createCalls).toHaveLength(1);
  });

  it('O5 Lazada: two identical items are two order items of one eSIM each', async () => {
    addLazadaOrder(test, 5001, 'pending', [lazada[0], lazada[0]]);
    await postPush(
      test,
      'lazada',
      test.lazada.signedPush({
        message_type: 0,
        data: { trade_order_id: '5001' },
      }),
    ).expect(200);
    await test.settle();
    const order = await test.prisma.order.findFirstOrThrow({
      include: { items: { include: { esims: true } } },
    });
    expect(order.items).toHaveLength(2);
    expect(order.items.map((item) => item.esims.length)).toEqual([1, 1]);
  });

  it('A1 a push with a bad signature is refused and stores nothing', async () => {
    addShopeeOrder(test, 'SN-A1', 'READY_TO_SHIP', [[shopee[0], 1]]);
    const push = shopeeOrderPush(test, 'SN-A1', 'READY_TO_SHIP');
    await postPush(test, 'shopee', {
      ...push,
      authorization: '0'.repeat(32),
    }).expect(401);
    await postPush(test, 'lazada', {
      body: '{"message_type":0,"data":{"trade_order_id":"1"}}',
      authorization: 'bad',
    }).expect(401);
    expect(await test.prisma.order.count()).toBe(0);
  });

  it('pushes for an unknown channel are 404, and the provider route is not taken over', async () => {
    await postPush(test, 'shopee' as never, {
      body: '{}',
      authorization: '',
    }).expect(401);
    const { default: request } = await import('supertest');
    await request(test.app.getHttpServer())
      .post('/webhooks/channels/tiktok')
      .send({})
      .expect(404);
    const provider = await request(test.app.getHttpServer())
      .post('/webhooks/provider')
      .send({ code: '0000' });
    expect(provider.body).toEqual({ code: '1001', msg: 'invalid signature' });
  });

  describe('O21 pushAck_fast / O30 shopeePush_writeBeforeAck', () => {
    it('Lazada answers before fetching the order', async () => {
      let fetched = false;
      const original = test.lazada.getOrder.bind(test.lazada);
      test.lazada.getOrder = async (orderId: string) => {
        await new Promise((resolve) => setTimeout(resolve, 300));
        fetched = true;
        return original(orderId);
      };
      addLazadaOrder(test, 5002, 'pending', [lazada[0]]);
      await postPush(
        test,
        'lazada',
        test.lazada.signedPush({
          message_type: 0,
          data: { trade_order_id: '5002' },
        }),
      ).expect(200);
      expect(fetched).toBe(false);
      await test.settle();
      expect(fetched).toBe(true);
      expect(await test.prisma.order.count()).toBe(1);
      test.lazada.getOrder = original;
    });

    it('Shopee answers non-2xx when the order cannot be stored, then the poll brings it in once', async () => {
      const original = test.shopee.getOrderDetail.bind(test.shopee);
      test.shopee.getOrderDetail = async () => {
        throw new Error('get_order_detail failed');
      };
      addShopeeOrder(test, 'SN-O30', 'READY_TO_SHIP', [[shopee[0], 1]]);
      const push = shopeeOrderPush(test, 'SN-O30', 'READY_TO_SHIP');
      await postPush(test, 'shopee', push).expect(503);
      expect(await test.prisma.order.count()).toBe(0);
      test.shopee.getOrderDetail = original;

      test.shopee.lostPushes.push(JSON.parse(push.body));
      await test.get(ChannelPollService).pollAll();
      await test.settle();
      expect(await test.prisma.order.count()).toBe(1);
      expect(test.shopee.confirmed).toHaveLength(1);
    });

    it('Shopee answers non-2xx when storing takes longer than the deadline', async () => {
      const original = test.shopee.getOrderDetail.bind(test.shopee);
      test.shopee.getOrderDetail = async (orderSn: string) => {
        await new Promise((resolve) => setTimeout(resolve, 2700));
        return original(orderSn);
      };
      addShopeeOrder(test, 'SN-SLOW', 'READY_TO_SHIP', [[shopee[0], 1]]);
      await postPush(
        test,
        'shopee',
        shopeeOrderPush(test, 'SN-SLOW', 'READY_TO_SHIP'),
      ).expect(503);
      test.shopee.getOrderDetail = original;
      await new Promise((resolve) => setTimeout(resolve, 300));
      await test.settle();
    });
  });

  it('O31 shopeeLostPush_pagingAndConfirm: 150 lost pushes, 2 pages, each confirmed after the write', async () => {
    for (let index = 0; index < 150; index++) {
      const orderSn = `SN-LOST-${index}`;
      addShopeeOrder(test, orderSn, 'UNPAID', [[shopee[0], 1]]);
      test.shopee.lostPushes.push({
        shop_id: 200001,
        code: 3,
        timestamp: 0,
        data: { ordersn: orderSn },
      });
    }
    const [report] = await test.get(ChannelPollService).pollAll();
    expect(report).toMatchObject({ channel: 'SHOPEE', events: 150, failed: 0 });
    expect(test.shopee.confirmed).toHaveLength(2);
    expect(test.shopee.confirmed[1]).toBeGreaterThan(test.shopee.confirmed[0]);
    expect(await test.prisma.order.count()).toBe(150);

    // A crash after the write and before the confirm: the page comes again, nothing doubles
    test.shopee.lostPushes.push({
      shop_id: 200001,
      code: 3,
      timestamp: 0,
      data: { ordersn: 'SN-LOST-0' },
    });
    await test.get(ChannelPollService).pollAll();
    expect(await test.prisma.order.count()).toBe(150);
  }, 60_000);

  it('O39 poll_roundTimeCap: a slow poll stops before its lock runs out; the next round fetches the rest', async () => {
    const lostPushes = Array.from({ length: 150 }, (_, index) => {
      const orderSn = `SN-O39-${index}`;
      addShopeeOrder(test, orderSn, 'UNPAID', [[shopee[0], 1]]);
      return {
        shop_id: 200001,
        code: 3,
        timestamp: 0,
        data: { ordersn: orderSn },
      };
    });
    test.shopee.lostPushes.push(...lostPushes);
    // The first page takes so long that the round's time is used up
    const realNow = Date.now.bind(Date);
    const clock = vi
      .spyOn(Date, 'now')
      .mockImplementation(
        () => realNow() + (test.shopee.confirmed.length > 0 ? 9 * 60_000 : 0),
      );
    const [slowRound] = await test.get(ChannelPollService).pollAll();
    clock.mockRestore();

    expect(slowRound).toMatchObject({ channel: 'SHOPEE', events: 100 });
    expect(test.shopee.confirmed).toHaveLength(1);
    expect(await test.prisma.order.count()).toBe(100);
    // The second page was never confirmed, so Shopee sends it again (doc/05 row 5.9a)
    test.shopee.lostPushes.push(...lostPushes.slice(100));
    await test.get(ChannelPollService).pollAll();
    expect(await test.prisma.order.count()).toBe(150);
    expect(test.shopee.confirmed).toHaveLength(2);
  }, 60_000);

  it('T1 poll_oneBadOrder_othersProcessed: one bad order does not stop the other four', async () => {
    for (let index = 0; index < 5; index++) {
      const orderSn = `SN-T1-${index}`;
      if (index !== 2)
        addShopeeOrder(test, orderSn, 'UNPAID', [[shopee[0], 1]]);
      test.shopee.lostPushes.push({
        shop_id: 200001,
        code: 3,
        timestamp: 0,
        data: { ordersn: orderSn },
      });
    }
    const [report] = await test.get(ChannelPollService).pollAll();
    expect(report).toMatchObject({ events: 5, failed: 1 });
    expect(await test.prisma.order.count()).toBe(4);
    // Not confirmed: the page comes back next round
    expect(test.shopee.confirmed).toEqual([]);
  });

  it('A6 registry_skipsMissingMethods: the website has no poll and is skipped', async () => {
    const reports = await test.get(ChannelPollService).pollAll();
    expect(reports.map((report) => report.channel).sort()).toEqual([
      'LAZADA',
      'SHOPEE',
    ]);
  });

  it('O18 cancel_beforePurchase: nothing bought, every eSIM VOID', async () => {
    addShopeeOrder(test, 'SN-O18', 'UNPAID', [[shopee[0], 2]]);
    await postPush(
      test,
      'shopee',
      shopeeOrderPush(test, 'SN-O18', 'UNPAID'),
    ).expect(200);
    test.shopee.orders.get('SN-O18')!.order_status = 'CANCELLED';
    await postPush(
      test,
      'shopee',
      shopeeOrderPush(test, 'SN-O18', 'CANCELLED'),
    ).expect(200);
    await test.settle();

    const order = await findOrder(test, 'SHOPEE', 'SN-O18');
    expect(order?.status).toBe('VOID');
    expect(
      (await esimsOfOrder(test, order!.id)).map((esim) => esim.status),
    ).toEqual(['VOID', 'VOID']);
    expect(test.provider.createCalls).toHaveLength(0);
  });
});
