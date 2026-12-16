import request from 'supertest';
import {
  addLazadaOrder,
  addShopeeOrder,
  esimsOfOrder,
  findOrder,
  newRequestId,
  postProviderEvent,
  postPush,
  postWebsiteOrder,
  shopeeOrderPush,
  soldVariations,
  type SoldVariation,
} from '../support/order-helpers.js';
import { createTestApp, type TestApp } from '../support/test-app.js';
import { show, step } from './narrate.js';

/**
 * README "Incoming orders": one order on each channel with 2 items and
 * 3 units; the same order and the same provider webhook arrive twice;
 * in the end each order has exactly 3 eSIMs, bought and delivered once.
 */
describe('scenario: orders on every channel', () => {
  let test: TestApp;

  beforeAll(async () => {
    test = await createTestApp();
  });

  afterAll(async () => {
    await test.app.close();
  });

  /** Issues every eSIM of the order and sends each provider webhook twice */
  async function issueTwice(orderId: string): Promise<void> {
    for (const esim of await esimsOfOrder(test, orderId)) {
      const event = test.provider.issue(esim.id);
      const first = await postProviderEvent(test, event);
      const again = await postProviderEvent(test, event);
      expect([first.body.code, again.body.code]).toEqual(['0000', '0000']);
    }
    await test.settle();
  }

  async function showOrder(orderId: string): Promise<void> {
    const order = await test.prisma.order.findUniqueOrThrow({
      where: { id: orderId },
    });
    const esims = await esimsOfOrder(test, orderId);
    show('order status', order.status);
    show(
      'eSIMs',
      esims.map((esim) => `${esim.status}${esim.qrCode ? ' (QR stored)' : ''}`),
    );
    expect(order.status).toBe('COMPLETE');
    expect(esims).toHaveLength(3);
    expect(esims.every((esim) => esim.qrCode !== null)).toBe(true);
  }

  it('website: two clicks with one requestId make one order', async () => {
    const [first, second] = await soldVariations(test, 'WEBSITE', 2);
    step('Website: the page asks for a requestId, the buyer clicks Pay twice');
    const requestId = await newRequestId(test);
    const body = {
      requestId,
      items: [
        { variationRef: first.variationRef, quantity: 2 },
        { variationRef: second.variationRef, quantity: 1 },
      ],
    };
    const click = await postWebsiteOrder(test, body).expect(201);
    const again = await postWebsiteOrder(test, body).expect(201);
    show('first click', `${click.body.orderId} created=${click.body.created}`);
    show('second click', `${again.body.orderId} created=${again.body.created}`);
    expect(again.body.orderId).toBe(click.body.orderId);
    await test.settle();
    show('provider order/create calls', test.provider.createCalls.length);
    expect(test.provider.createCalls).toHaveLength(3);

    step('Provider webhooks: each eSIM issued, each webhook sent twice');
    await issueTwice(click.body.orderId);
    await showOrder(click.body.orderId);
    const view = await request(test.app.getHttpServer())
      .get(`/orders/${click.body.orderId}`)
      .expect(200);
    show(
      'buyer sees QR codes',
      view.body.items.flatMap((item: { esims: unknown[] }) => item.esims)
        .length,
    );
  });

  it('Shopee: the same push twice is one order, shipped once', async () => {
    test.provider.reset();
    const [first, second] = await soldVariations(test, 'SHOPEE', 2);
    step('Shopee: order push (code 3) arrives twice for SN-SCENARIO');
    addShopeeOrder(test, 'SN-SCENARIO', 'READY_TO_SHIP', [
      [first, 2],
      [second, 1],
    ]);
    for (let time = 0; time < 2; time++) {
      await postPush(
        test,
        'shopee',
        shopeeOrderPush(test, 'SN-SCENARIO', 'READY_TO_SHIP'),
      ).expect(200);
    }
    await test.settle();
    const order = await findOrder(test, 'SHOPEE', 'SN-SCENARIO');
    const stored = await test.prisma.order.count({
      where: { channel: 'SHOPEE' },
    });
    show('orders stored', stored);
    expect(stored).toBe(1);
    show('provider order/create calls', test.provider.createCalls.length);
    expect(test.provider.createCalls).toHaveLength(3);

    step('Provider webhooks twice each, then Shopee ship_order');
    await issueTwice(order!.id);
    await showOrder(order!.id);
    show('Shopee ship_order calls', test.shopee.shipped);
    expect(test.shopee.shipped).toEqual(['SN-SCENARIO']);
  });

  it('Lazada: one line per unit, the push twice, delivered once', async () => {
    test.provider.reset();
    const [first, second]: SoldVariation[] = await soldVariations(
      test,
      'LAZADA',
      2,
    );
    step('Lazada: order push (type 0) arrives twice; Lazada lists each unit');
    addLazadaOrder(test, 900001, 'pending', [first, first, second]);
    for (let time = 0; time < 2; time++) {
      await postPush(
        test,
        'lazada',
        test.lazada.signedPush({
          message_type: 0,
          data: { trade_order_id: '900001' },
        }),
      ).expect(200);
      await test.settle();
    }
    const order = await findOrder(test, 'LAZADA', '900001');
    const items = await test.prisma.orderItem.count({
      where: { orderId: order!.id },
    });
    show('order items stored', items);
    show('provider order/create calls', test.provider.createCalls.length);
    expect(test.provider.createCalls).toHaveLength(3);

    step('Provider webhooks twice each, then Lazada digital delivery');
    await issueTwice(order!.id);
    await showOrder(order!.id);
    const delivered = test.lazada.delivered.flatMap(
      (delivery) => delivery.orderItemIds,
    );
    show('Lazada lines delivered', delivered);
    expect(new Set(delivered).size).toBe(delivered.length);
    expect(delivered).toHaveLength(3);
  });
});
