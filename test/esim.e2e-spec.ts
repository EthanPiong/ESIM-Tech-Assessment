import request from 'supertest';
import { HttpStatusError } from '../src/common/http/json-http.client.js';
import { AppLogger } from '../src/common/logger/app-logger.service.js';
import { toDecimal } from '../src/common/money/money.js';
import { ShopeeApiError } from '../src/integrations/shopee/shopee-api.client.js';
import { EsimDeliveryService } from '../src/modules/esim/esim-delivery.service.js';
import { EsimPurchaseService } from '../src/modules/esim/esim-purchase.service.js';
import { EsimSyncService } from '../src/modules/esim/esim-sync.service.js';
import { ProfitService } from '../src/modules/profit/profit.service.js';
import { EsimRepository } from '../src/modules/esim/esim.repository.js';
import {
  addLazadaOrder,
  addShopeeOrder,
  esimsOfOrder,
  findOrder,
  later,
  newRequestId,
  postProviderEvent,
  postPush,
  postWebsiteOrder,
  shopeeOrderPush,
  soldVariations,
  type SoldVariation,
} from './support/order-helpers.js';
import { ChannelOrders } from './support/channel-orders.js';
import { signedProviderEvent } from './support/provider-signer.js';
import { TEST_PROVIDER_SECRET } from './support/fake-provider.js';
import {
  clearOrders,
  createTestApp,
  type TestApp,
} from './support/test-app.js';

const ACK = { code: '0000', msg: 'success' };

describe('eSIM purchase, provider webhook and sync', () => {
  let test: TestApp;
  let lazada: SoldVariation[];
  let shopee: SoldVariation[];
  let website: SoldVariation[];
  let orders: ChannelOrders;
  let nextLazadaOrder = 7000;
  const sweep = (now: Date) => test.get(EsimSyncService).sweep(now);

  /** A paid Lazada order with one eSIM per variation, bought and waiting for the webhook */
  async function lazadaOrder(variations: SoldVariation[], status = 'pending') {
    const orderId = ++nextLazadaOrder;
    addLazadaOrder(test, orderId, status, variations);
    await postPush(
      test,
      'lazada',
      test.lazada.signedPush({
        message_type: 0,
        data: { trade_order_id: String(orderId) },
      }),
    ).expect(200);
    await test.settle();
    const order = await findOrder(test, 'LAZADA', String(orderId));
    return {
      orderRef: String(orderId),
      order: order!,
      esims: await esimsOfOrder(test, order!.id),
    };
  }

  async function websiteOrder(quantity: number) {
    const requestId = await newRequestId(test);
    const answer = await postWebsiteOrder(test, {
      requestId,
      items: [{ variationRef: website[0].variationRef, quantity }],
    }).expect(201);
    await test.settle();
    return answer.body.orderId as string;
  }

  beforeAll(async () => {
    test = await createTestApp();
    lazada = await soldVariations(test, 'LAZADA', 3);
    shopee = await soldVariations(test, 'SHOPEE', 1);
    website = await soldVariations(test, 'WEBSITE', 1);
    orders = await ChannelOrders.create(test);
  });

  afterAll(async () => {
    await test.app.close();
  });

  beforeEach(async () => {
    await clearOrders(test.prisma);
    test.provider.reset();
    test.lazada.orders.clear();
    test.lazada.delivered.length = 0;
    test.shopee.orders.clear();
    test.shopee.shipped.length = 0;
  });

  it('happy path: bought, issued by webhook, delivered once, order COMPLETE', async () => {
    const { order, esims } = await lazadaOrder([lazada[0]]);
    expect(esims[0].status).toBe('BUYING');
    expect(test.provider.createCalls[0]).toMatchObject({
      channelOrderNo: esims[0].id,
      providerKey: esims[0].providerKey,
    });

    const answer = await postProviderEvent(
      test,
      test.provider.issue(esims[0].id),
    );
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual(ACK);
    await test.settle();

    const [esim] = await esimsOfOrder(test, order.id);
    expect(esim).toMatchObject({
      status: 'COMPLETE',
      providerRef: 'PV00000001',
    });
    expect(esim.qrCode).toContain('LPA:1$');
    expect(test.lazada.delivered).toHaveLength(1);
    expect((await findOrder(test, 'LAZADA', order.channelRef))?.status).toBe(
      'COMPLETE',
    );
  });

  it('O8 webhook_beforeCreateResponse: matched by the stored key, one eSIM', async () => {
    test.provider.beforeCreateAnswer = async (channelOrderNo) => {
      const answer = await postProviderEvent(
        test,
        test.provider.issue(channelOrderNo),
      );
      expect(answer.body).toEqual(ACK);
    };
    const { order } = await lazadaOrder([lazada[0]]);
    await test.settle();
    const [esim] = await esimsOfOrder(test, order.id);
    expect(esim.status).toBe('COMPLETE');
    expect(test.provider.orders.size).toBe(1);
    expect(test.lazada.delivered).toHaveLength(1);
  });

  it('O9 providerWebhook_duplicate: the same webhook twice delivers once', async () => {
    const { esims } = await lazadaOrder([lazada[0]]);
    const event = test.provider.issue(esims[0].id);
    await Promise.all([
      postProviderEvent(test, event),
      postProviderEvent(test, event),
    ]);
    await postProviderEvent(test, event);
    await test.settle();
    expect(test.lazada.delivered).toHaveLength(1);
  });

  it('O9 a later webhook with another QR code for the same key never replaces the stored one', async () => {
    const { order, esims } = await lazadaOrder([lazada[0]]);
    const first = test.provider.issue(esims[0].id) as {
      data: Record<string, unknown> & { orderInfo: { qrCode: string } };
    };
    await postProviderEvent(test, first).expect(200);
    await test.settle();
    const stored = first.data.orderInfo.qrCode;
    const second = signedProviderEvent(
      {
        code: '0000',
        msg: 'success',
        timestamp: '2026-12-15T10:05:00Z',
        data: {
          ...first.data,
          orderInfo: { ...first.data.orderInfo, qrCode: 'LPA:1$other$Q2' },
        },
      },
      TEST_PROVIDER_SECRET,
    );
    expect((await postProviderEvent(test, second).expect(200)).body.code).toBe(
      '0000',
    );
    await test.settle();
    expect((await esimsOfOrder(test, order.id))[0]).toMatchObject({
      status: 'COMPLETE',
      qrCode: stored,
    });
    expect(test.lazada.delivered).toHaveLength(1);
  });

  it('O10 / O35 providerWebhook_badSignature: non-0000, nothing changes', async () => {
    const { order, esims } = await lazadaOrder([lazada[0]]);
    const event = test.provider.issue(esims[0].id) as {
      data: { orderInfo: { qrCode: string } };
    };
    event.data.orderInfo.qrCode = 'LPA:1$attacker.example$X';
    const answer = await postProviderEvent(test, event as never);
    expect(answer.body.code).not.toBe('0000');
    expect((await esimsOfOrder(test, order.id))[0]).toMatchObject({
      status: 'BUYING',
      qrCode: null,
    });
  });

  it('O11 providerWebhook_unknownKey: answered exactly 0000', async () => {
    const event = signedProviderEvent(
      {
        code: '0000',
        msg: 'success',
        data: {
          eventType: 1,
          idempotencyKey: 'not-ours',
          orderInfo: { orderNo: 'PV9', qrCode: 'LPA:1$x$y' },
        },
      },
      TEST_PROVIDER_SECRET,
    );
    const answer = await postProviderEvent(test, event);
    expect(answer.text).toBe('{"code":"0000","msg":"success"}');
  });

  it('O11 a late success for an old key (after a retry with a new key) is logged with the eSIM to find it', async () => {
    const { order, esims } = await lazadaOrder([lazada[0]]);
    const oldKey = esims[0].providerKey;
    await postProviderEvent(test, test.provider.fail(esims[0].id, '5044'));
    await sweep(later(6));
    const [retried] = await esimsOfOrder(test, order.id);
    expect(retried.providerKey).not.toBe(oldKey);

    const errorLog = vi.spyOn(test.get(AppLogger).pino, 'error');
    const late = signedProviderEvent(
      {
        code: '0000',
        msg: 'success',
        data: {
          eventType: 1,
          idempotencyKey: oldKey,
          orderInfo: {
            orderNo: 'PV-LATE',
            channelOrderNo: esims[0].id,
            qrCode: 'LPA:1$late$Q',
          },
        },
      },
      TEST_PROVIDER_SECRET,
    );
    const answer = await postProviderEvent(test, late);
    await test.settle();
    expect(answer.text).toBe('{"code":"0000","msg":"success"}');
    expect((await esimsOfOrder(test, order.id))[0].qrCode).toBeNull();
    expect(errorLog).toHaveBeenCalledWith(
      expect.objectContaining({
        providerKey: oldKey,
        channelOrderNo: esims[0].id,
        providerRef: 'PV-LATE',
      }),
      expect.any(String),
    );
    errorLog.mockRestore();
  });

  it('O22 eventType4and5_ignored: 0000 and no change', async () => {
    const { order } = await lazadaOrder([lazada[0]]);
    for (const eventType of [4, 5]) {
      const event = signedProviderEvent(
        {
          code: '0000',
          msg: 'success',
          data: {
            eventType,
            businessType: 'ESIM',
            data: [{ iccid: '1', iccidOrderList: ['PV1'] }],
          },
        },
        TEST_PROVIDER_SECRET,
      );
      expect((await postProviderEvent(test, event)).body).toEqual(ACK);
    }
    expect((await esimsOfOrder(test, order.id))[0].status).toBe('BUYING');
  });

  it('O12 / O36 providerWebhook_replyAfterWrite: a failed write is non-0000, the resend works once', async () => {
    const { order, esims } = await lazadaOrder([lazada[0]]);
    const event = test.provider.issue(esims[0].id);
    const save = vi
      .spyOn(test.get(EsimRepository), 'saveIssued')
      .mockRejectedValueOnce(new Error('database down'));
    const failed = await postProviderEvent(test, event);
    expect(failed.body.code).not.toBe('0000');
    expect((await esimsOfOrder(test, order.id))[0].status).toBe('BUYING');

    expect((await postProviderEvent(test, event)).body).toEqual(ACK);
    await test.settle();
    expect((await esimsOfOrder(test, order.id))[0].status).toBe('COMPLETE');
    expect(test.lazada.delivered).toHaveLength(1);
    save.mockRestore();
  });

  // 5044 and 4010 are retried, so the order waits (PROCESSING); the others are final
  it.each([
    ['5044', 'PROCESSING'],
    ['4010', 'PROCESSING'],
    ['4009', 'FAILURE'],
    ['4013', 'FAILURE'],
    ['4000', 'FAILURE'],
  ])(
    'O14 issueFail_%s: FAILURE with the code, order %s',
    async (code, orderStatus) => {
      const { order, esims } = await lazadaOrder([lazada[0]]);
      expect(
        (await postProviderEvent(test, test.provider.fail(esims[0].id, code)))
          .body,
      ).toEqual(ACK);
      const [esim] = await esimsOfOrder(test, order.id);
      expect(esim).toMatchObject({ status: 'FAILURE', failureReason: code });
      expect((await findOrder(test, 'LAZADA', order.channelRef))?.status).toBe(
        orderStatus,
      );
    },
  );

  it('O15 issueFail5044_thenSweep: a new key, ordered again, one eSIM in the end', async () => {
    const { order, esims } = await lazadaOrder([lazada[0]]);
    await postProviderEvent(test, test.provider.fail(esims[0].id, '5044'));
    test.provider.orders.clear(); // the failed order holds no eSIM

    await sweep(later(6));
    const [retried] = await esimsOfOrder(test, order.id);
    expect(retried.status).toBe('BUYING');
    expect(retried.providerKey).not.toBe(esims[0].providerKey);

    await postProviderEvent(test, test.provider.issue(retried.id));
    await test.settle();
    expect((await esimsOfOrder(test, order.id))[0].status).toBe('COMPLETE');
    expect(test.provider.orders.size).toBe(1);
  });

  it('O6 / O24 a request that never reached the provider is sent again with the same key', async () => {
    test.provider.nextCreateResults.push({
      outcome: 'RETRYABLE',
      code: '0429',
    });
    const { order, esims } = await lazadaOrder([lazada[0]]);
    expect(esims[0].status).toBe('BUYING');
    expect(test.provider.orders.size).toBe(0);

    await sweep(later(11));
    expect(test.provider.createCalls.map((call) => call.providerKey)).toEqual([
      esims[0].providerKey,
      esims[0].providerKey,
    ]);
    expect(test.provider.orders.size).toBe(1);
    expect((await esimsOfOrder(test, order.id))[0].status).toBe('BUYING');
  });

  it('O7 create_subCode5000: stays BUYING with the same key', async () => {
    test.provider.nextCreateResults.push({ outcome: 'IN_PROGRESS' });
    const { order, esims } = await lazadaOrder([lazada[0]]);
    expect((await esimsOfOrder(test, order.id))[0]).toMatchObject({
      status: 'BUYING',
      providerKey: esims[0].providerKey,
    });
  });

  it('O16 crashAfterKeySaved_sweep: claimed but never sent, sweep sends it with the same key', async () => {
    addShopeeOrder(test, 'SN-O16', 'UNPAID', [[shopee[0], 1]]);
    await postPush(
      test,
      'shopee',
      shopeeOrderPush(test, 'SN-O16', 'UNPAID'),
    ).expect(200);
    const order = await findOrder(test, 'SHOPEE', 'SN-O16');
    const [esim] = await esimsOfOrder(test, order!.id);
    await test.prisma.order.update({
      where: { id: order!.id },
      data: { status: 'PROCESSING' },
    });
    await test.prisma.esim.update({
      where: { id: esim.id },
      data: { status: 'BUYING' },
    });

    await sweep(later(11));
    expect(test.provider.createCalls).toEqual([
      expect.objectContaining({ providerKey: esim.providerKey }),
    ]);
  });

  it('O17 / T2 one of three fails: the others are delivered, order PARTIAL with a reason', async () => {
    test.provider.nextCreateResults.push(
      { outcome: 'ACCEPTED', providerRef: 'unused' },
      { outcome: 'REJECTED', code: '5013' },
    );
    const { order, esims } = await lazadaOrder([
      lazada[0],
      lazada[1],
      lazada[2],
    ]);
    expect(esims.map((esim) => esim.status)).toEqual([
      'BUYING',
      'FAILURE',
      'BUYING',
    ]);
    for (const esim of [esims[0], esims[2]])
      await postProviderEvent(test, test.provider.issue(esim.id));
    await test.settle();

    const stored = await findOrder(test, 'LAZADA', order.channelRef);
    expect(stored).toMatchObject({
      status: 'PARTIAL',
      failureReason: '1 of 3 eSIMs failed',
    });
    expect(test.lazada.delivered).toHaveLength(2);
  });

  it('a failure still being retried keeps the order PROCESSING: Shopee is shipped only after the retry', async () => {
    test.provider.nextCreateResults.push(
      { outcome: 'ACCEPTED', providerRef: 'unused' },
      { outcome: 'REJECTED', code: '5044' },
    );
    const placed = await orders.placeOrder('SHOPEE', 2, false);
    const [delivered, failed] = await esimsOfOrder(test, placed.orderId);
    expect(failed).toMatchObject({ status: 'FAILURE', failureReason: '5044' });
    await postProviderEvent(test, test.provider.issue(delivered.id));
    await test.settle();
    expect((await findOrder(test, 'SHOPEE', placed.orderRef))?.status).toBe(
      'PROCESSING',
    );
    expect(test.shopee.shipped).toEqual([]);

    await sweep(later(6));
    const [, retried] = await esimsOfOrder(test, placed.orderId);
    expect(retried.status).toBe('BUYING');
    await postProviderEvent(test, test.provider.issue(retried.id));
    await test.settle();
    expect((await findOrder(test, 'SHOPEE', placed.orderRef))?.status).toBe(
      'COMPLETE',
    );
    expect(test.shopee.shipped).toEqual([placed.orderRef]);
  });

  it('a Shopee ship that fails for now (503) is sent again by the sweep, and only once', async () => {
    const original = test.shopee.shipOrder.bind(test.shopee);
    let failures = 1;
    test.shopee.shipOrder = async (orderSn) => {
      if (failures-- > 0) throw new HttpStatusError(503, 'busy');
      await original(orderSn);
    };
    const placed = await orders.placeOrder('SHOPEE', 1);
    expect((await findOrder(test, 'SHOPEE', placed.orderRef))?.status).toBe(
      'COMPLETE',
    );
    expect(test.shopee.shipped).toEqual([]);

    await sweep(later(1));
    await sweep(later(2));
    test.shopee.shipOrder = original;
    expect(test.shopee.shipped).toEqual([placed.orderRef]);
  });

  it('two processes shipping the same order at once ship it once', async () => {
    const original = test.shopee.shipOrder.bind(test.shopee);
    let failures = 1;
    test.shopee.shipOrder = async (orderSn) => {
      if (failures-- > 0) throw new HttpStatusError(503, 'busy');
      await new Promise((resolve) => setTimeout(resolve, 200));
      await original(orderSn);
    };
    const placed = await orders.placeOrder('SHOPEE', 1);
    expect(test.shopee.shipped).toEqual([]);
    const delivery = test.get(EsimDeliveryService);
    await Promise.all([
      delivery.shipOnChannel(placed.orderId),
      delivery.shipOnChannel(placed.orderId),
    ]);
    test.shopee.shipOrder = original;
    expect(test.shopee.shipped).toEqual([placed.orderRef]);
  });

  it('a Shopee ship that is refused is not sent again', async () => {
    let calls = 0;
    const original = test.shopee.shipOrder.bind(test.shopee);
    test.shopee.shipOrder = async () => {
      calls++;
      throw new ShopeeApiError(
        '/api/v2/logistics/ship_order',
        'logistics.order_status_error',
        'order is not ready to ship',
      );
    };
    const placed = await orders.placeOrder('SHOPEE', 1);
    await sweep(later(1));
    test.shopee.shipOrder = original;
    expect(calls).toBe(1);
    const stored = await findOrder(test, 'SHOPEE', placed.orderRef);
    expect(stored?.channelShipTime).not.toBeNull();
  });

  it('PARTIAL, then COMPLETE after the failed eSIM is refunded: Shopee is shipped once', async () => {
    test.provider.nextCreateResults.push(
      { outcome: 'ACCEPTED', providerRef: 'unused' },
      { outcome: 'REJECTED', code: '5013' },
    );
    const placed = await orders.placeOrder('SHOPEE', 2, false);
    const [delivered] = await esimsOfOrder(test, placed.orderId);
    await postProviderEvent(test, test.provider.issue(delivered.id));
    await test.settle();
    expect((await findOrder(test, 'SHOPEE', placed.orderRef))?.status).toBe(
      'PARTIAL',
    );
    expect(test.shopee.shipped).toEqual([placed.orderRef]);

    await orders.refundFirstEsim(placed, placed.variation.buyerPrice);
    await test.settle();
    expect((await findOrder(test, 'SHOPEE', placed.orderRef))?.status).toBe(
      'COMPLETE',
    );
    expect(test.shopee.shipped).toEqual([placed.orderRef]);
  });

  /** A paid Shopee order of one eSIM, bought and waiting for the provider */
  async function shopeeOrderBeingBought(orderSn: string) {
    addShopeeOrder(test, orderSn, 'READY_TO_SHIP', [[shopee[0], 1]]);
    await postPush(
      test,
      'shopee',
      shopeeOrderPush(test, orderSn, 'READY_TO_SHIP'),
    ).expect(200);
    await test.settle();
    const order = await findOrder(test, 'SHOPEE', orderSn);
    return { order: order!, esims: await esimsOfOrder(test, order!.id) };
  }

  async function setShopeeStatus(orderSn: string, status: string) {
    test.shopee.orders.get(orderSn)!.order_status = status;
    await postPush(
      test,
      'shopee',
      shopeeOrderPush(test, orderSn, status),
    ).expect(200);
    await test.settle();
  }

  it('Shopee IN_CANCEL holds the order; the seller rejects the cancel and it is delivered', async () => {
    const { order, esims } = await shopeeOrderBeingBought('SN-HOLD');
    expect(esims[0].status).toBe('BUYING');
    await setShopeeStatus('SN-HOLD', 'IN_CANCEL');
    expect((await findOrder(test, 'SHOPEE', 'SN-HOLD'))?.status).toBe(
      'PENDING',
    );

    // Issued while the cancel is decided: QR and cost kept, nothing handed over
    await postProviderEvent(test, test.provider.issue(esims[0].id)).expect(200);
    await test.settle();
    expect((await esimsOfOrder(test, order.id))[0].status).toBe('READY');
    await sweep(later(30));
    expect((await esimsOfOrder(test, order.id))[0].status).toBe('READY');
    expect(test.shopee.shipped).toEqual([]);

    await setShopeeStatus('SN-HOLD', 'READY_TO_SHIP');
    await sweep(later(30));
    expect((await esimsOfOrder(test, order.id))[0].status).toBe('COMPLETE');
    expect((await findOrder(test, 'SHOPEE', 'SN-HOLD'))?.status).toBe(
      'COMPLETE',
    );
    expect(test.shopee.shipped).toEqual(['SN-HOLD']);
  });

  it('Shopee IN_CANCEL then CANCELLED: nothing delivered, the order is VOID', async () => {
    const { order, esims } = await shopeeOrderBeingBought('SN-GONE');
    await setShopeeStatus('SN-GONE', 'IN_CANCEL');
    await postProviderEvent(test, test.provider.issue(esims[0].id)).expect(200);
    await test.settle();
    await setShopeeStatus('SN-GONE', 'CANCELLED');
    await sweep(later(30));
    expect((await findOrder(test, 'SHOPEE', 'SN-GONE'))?.status).toBe('VOID');
    const [esim] = await esimsOfOrder(test, order.id);
    expect(esim.status).not.toBe('COMPLETE');
    expect(esim.qrCode).not.toBeNull();
    expect(test.shopee.shipped).toEqual([]);
  });

  it('O19 cancel_duringPurchase_lateIssue: stored, not delivered, cost kept', async () => {
    const { orderRef, order, esims } = await lazadaOrder([lazada[0]]);
    test.lazada.orders.get(orderRef)!.order.statuses = ['canceled'];
    await postPush(
      test,
      'lazada',
      test.lazada.signedPush({
        message_type: 0,
        data: { trade_order_id: orderRef },
      }),
    ).expect(200);
    await test.settle();
    expect((await findOrder(test, 'LAZADA', orderRef))?.status).toBe('VOID');

    expect(
      (await postProviderEvent(test, test.provider.issue(esims[0].id))).body,
    ).toEqual(ACK);
    await test.settle();
    const [esim] = await esimsOfOrder(test, order.id);
    expect(esim.status).toBe('VOID');
    expect(esim.qrCode).not.toBeNull();
    expect(test.lazada.delivered).toHaveLength(0);
  });

  it('O19 cancelled while being bought and the webhook is lost: the sync job records the QR code and cost, never re-orders', async () => {
    const { orderRef, order, esims } = await lazadaOrder([lazada[0]]);
    test.lazada.orders.get(orderRef)!.order.statuses = ['canceled'];
    await postPush(
      test,
      'lazada',
      test.lazada.signedPush({
        message_type: 0,
        data: { trade_order_id: orderRef },
      }),
    ).expect(200);
    await test.settle();
    expect((await esimsOfOrder(test, order.id))[0].status).toBe('VOID');

    // Not issued yet: asked again later, never ordered again
    await sweep(later(11));
    expect(test.provider.createCalls).toHaveLength(1);
    test.provider.issue(esims[0].id); // issued, but the webhook is lost
    await sweep(later(22));
    const [esim] = await esimsOfOrder(test, order.id);
    expect(esim.status).toBe('VOID');
    expect(esim.qrCode).not.toBeNull();
    expect(test.lazada.delivered).toHaveLength(0);
    expect(test.provider.createCalls).toHaveLength(1);
    const profit = await test.get(ProfitService).orderProfit(order.id);
    expect(profit.providerCost).not.toBe('0');
  });

  it('O19 cancelled while being bought and the provider has no such order: never ordered again', async () => {
    const { orderRef, order } = await lazadaOrder([lazada[0]]);
    test.lazada.orders.get(orderRef)!.order.statuses = ['canceled'];
    await postPush(
      test,
      'lazada',
      test.lazada.signedPush({
        message_type: 0,
        data: { trade_order_id: orderRef },
      }),
    ).expect(200);
    await test.settle();
    test.provider.orders.clear();
    await sweep(later(11));
    await sweep(later(22));
    expect(test.provider.createCalls).toHaveLength(1);
    expect((await esimsOfOrder(test, order.id))[0].status).toBe('VOID');
  });

  it('O19 a voided eSIM the provider does not know is asked about once per interval, not every round', async () => {
    const { orderRef, order } = await lazadaOrder([lazada[0]]);
    test.lazada.orders.get(orderRef)!.order.statuses = ['canceled'];
    await postPush(
      test,
      'lazada',
      test.lazada.signedPush({
        message_type: 0,
        data: { trade_order_id: orderRef },
      }),
    ).expect(200);
    await test.settle();
    test.provider.orders.clear();
    const [esim] = await esimsOfOrder(test, order.id);
    // Real time, not later(): the wait is measured from the update time the database writes
    await test.prisma
      .$executeRaw`UPDATE esim SET update_time = now() - interval '11 minutes' WHERE id = ${esim.id}::uuid`;
    const findOrderSpy = vi.spyOn(test.provider, 'findOrder');
    await sweep(new Date());
    await sweep(new Date());
    expect(findOrderSpy).toHaveBeenCalledTimes(1);
    findOrderSpy.mockRestore();
  });

  it('O20 esim_concurrentTransition: two buyers at once, one provider call', async () => {
    addShopeeOrder(test, 'SN-O20', 'UNPAID', [[shopee[0], 1]]);
    await postPush(
      test,
      'shopee',
      shopeeOrderPush(test, 'SN-O20', 'UNPAID'),
    ).expect(200);
    const order = await findOrder(test, 'SHOPEE', 'SN-O20');
    // Paid, but nothing bought yet: the buyers below race for the one eSIM
    await test.prisma.order.update({
      where: { id: order!.id },
      data: { status: 'PROCESSING' },
    });
    const [esim] = await esimsOfOrder(test, order!.id);
    const purchase = test.get(EsimPurchaseService);
    const results = await Promise.all([
      purchase.buy(esim.id),
      purchase.buy(esim.id),
      purchase.buy(esim.id),
    ]);
    expect(results.filter((result) => result === 'ORDERED')).toHaveLength(1);
    expect(test.provider.createCalls).toHaveLength(1);
  });

  it('O23 esimSync_pullsQrWithoutWebhook: delivered once, a late webhook changes nothing', async () => {
    const { order, esims } = await lazadaOrder([lazada[0]]);
    const lateWebhook = test.provider.issue(esims[0].id); // issued, but the webhook is lost
    await sweep(later(11));
    await test.settle();
    expect((await esimsOfOrder(test, order.id))[0].status).toBe('COMPLETE');

    await postProviderEvent(test, lateWebhook);
    await test.settle();
    expect(test.lazada.delivered).toHaveLength(1);
  });

  it('a profile that failed at the provider is a FAILURE after the query', async () => {
    const { order, esims } = await lazadaOrder([lazada[0]]);
    test.provider.orders.get(esims[0].id)!.profileStatus = 'failed';
    await sweep(later(11));
    expect((await esimsOfOrder(test, order.id))[0]).toMatchObject({
      status: 'FAILURE',
      failureReason: 'PROFILE_FAILED',
    });
  });

  it('O25 balanceLow_pausesAllCreates: nothing ordered while paused, resume by order time', async () => {
    test.provider.nextCreateResults.push({ outcome: 'REJECTED', code: '4010' });
    const first = await websiteOrder(1);
    const second = await websiteOrder(2);
    expect(test.provider.createCalls).toHaveLength(1);
    expect(
      (await esimsOfOrder(test, second)).map((esim) => esim.status),
    ).toEqual(['PENDING', 'PENDING']);

    test.provider.balance = '0.01';
    await sweep(later(3));
    expect(test.provider.createCalls).toHaveLength(1);

    test.provider.balance = '1000.00';
    await sweep(later(3));
    const [firstEsim] = await esimsOfOrder(test, first);
    const secondEsims = await esimsOfOrder(test, second);
    expect(
      test.provider.createCalls.slice(1).map((call) => call.channelOrderNo),
    ).toEqual([firstEsim.id, ...secondEsims.map((esim) => esim.id)]);
  });

  it('O26 balanceResume_skipsRefunded: a refunded eSIM is not bought on resume', async () => {
    test.provider.nextCreateResults.push({ outcome: 'REJECTED', code: '4010' });
    await websiteOrder(1);
    const orderId = await websiteOrder(3);
    const order = await test.prisma.order.findUniqueOrThrow({
      where: { id: orderId },
    });
    const [refunded] = await esimsOfOrder(test, orderId);
    await request(test.app.getHttpServer())
      .post(`/orders/${order.channelRef}/refunds`)
      .set('x-admin-key', 'test-admin-key-0000')
      .send({
        refundRef: 'WR-1',
        items: [{ esimId: refunded.id, buyerRefund: '1.00' }],
      })
      .expect(201);

    // Needed: the cost of every eSIM waiting to be bought (the one that hit
    // the low balance plus the PENDING ones), except the refunded one
    const waiting = await test.prisma.esim.findMany({
      where: {
        refundItems: { none: { active: true } },
        OR: [
          { status: 'PENDING' },
          { status: 'FAILURE', failureReason: '4010' },
        ],
      },
      include: { orderItem: true },
    });
    expect(waiting).toHaveLength(3);
    const needed = waiting.reduce(
      (sum, esim) => sum.plus(esim.orderItem.providerCost),
      toDecimal('0'),
    );
    const callsBefore = test.provider.createCalls.length;
    test.provider.balance = needed.minus('0.01').toFixed(2);
    await sweep(later(3));
    expect(test.provider.createCalls).toHaveLength(callsBefore);
    test.provider.balance = needed.toFixed(2);
    await sweep(later(3));
    const esims = await esimsOfOrder(test, orderId);
    expect(esims.map((esim) => esim.status)).toEqual([
      'VOID',
      'BUYING',
      'BUYING',
    ]);
    expect(
      test.provider.createCalls.map((call) => call.channelOrderNo),
    ).not.toContain(refunded.id);
  });

  it('O26 low balance: eSIMs of an unpaid order are not counted in the balance needed', async () => {
    test.provider.nextCreateResults.push({ outcome: 'REJECTED', code: '4010' });
    const paidOrderId = await websiteOrder(1);
    addShopeeOrder(test, 'SN-UNPAID-BALANCE', 'UNPAID', [[shopee[0], 3]]);
    await postPush(
      test,
      'shopee',
      shopeeOrderPush(test, 'SN-UNPAID-BALANCE', 'UNPAID'),
    ).expect(200);
    const [paid] = await test.prisma.esim.findMany({
      where: { orderItem: { orderId: paidOrderId } },
      include: { orderItem: true },
    });
    // Exactly the paid eSIM's cost: enough only if the unpaid order is left out
    test.provider.balance = toDecimal(paid.orderItem.providerCost).toFixed(2);
    const callsBefore = test.provider.createCalls.length;
    await sweep(later(3));
    expect(
      test.provider.createCalls
        .slice(callsBefore)
        .map((call) => call.channelOrderNo),
    ).toEqual([paid.id]);
  });

  it('O33 esimSync_pendingStuck: ordered after 2 minutes, not while paused', async () => {
    addShopeeOrder(test, 'SN-O33', 'UNPAID', [[shopee[0], 1]]);
    await postPush(
      test,
      'shopee',
      shopeeOrderPush(test, 'SN-O33', 'UNPAID'),
    ).expect(200);
    const order = await findOrder(test, 'SHOPEE', 'SN-O33');
    await test.prisma.order.update({
      where: { id: order!.id },
      data: { status: 'PROCESSING' },
    });

    await sweep(new Date());
    expect(test.provider.createCalls).toHaveLength(0);
    await sweep(later(3));
    expect(test.provider.createCalls).toHaveLength(1);
  });

  it('O37 esimSync_readyStuck: delivered once later; never with an active refund', async () => {
    const { order, esims } = await lazadaOrder([lazada[0], lazada[1]]);
    for (const esim of esims) {
      await test.prisma.esim.update({
        where: { id: esim.id },
        data: { status: 'READY', qrCode: `LPA:1$x$${esim.seq}` },
      });
    }
    const refund = await test.prisma.refund.create({
      data: { orderId: order.id, channelRef: 'RV-O37', status: 'PENDING' },
    });
    await test.prisma.refundItem.create({
      data: {
        refundId: refund.id,
        esimId: esims[1].id,
        active: true,
        buyerRefund: '17.28',
      },
    });

    await sweep(later(3));
    await sweep(later(3));
    expect(test.lazada.delivered).toHaveLength(1);
    expect(
      (await esimsOfOrder(test, order.id)).map((esim) => esim.status),
    ).toEqual(['COMPLETE', 'READY']);
  });

  it('T4 sweep_timeout_marksFailure: waiting past 24 hours is TIMEOUT', async () => {
    const { order } = await lazadaOrder([lazada[0]]);
    // One minute short of 24 hours: still waiting
    expect((await sweep(later(24 * 60 - 1))).timedOut).toBe(0);
    const report = await sweep(later(24 * 60 + 1));
    expect(report.timedOut).toBe(1);
    expect((await esimsOfOrder(test, order.id))[0]).toMatchObject({
      status: 'FAILURE',
      failureReason: 'TIMEOUT',
    });
    expect((await findOrder(test, 'LAZADA', order.channelRef))?.status).toBe(
      'FAILURE',
    );
  });

  it('an unpaid order is never bought by the sync job, not even after hours', async () => {
    addShopeeOrder(test, 'SN-UNPAID', 'UNPAID', [[shopee[0], 2]]);
    await postPush(
      test,
      'shopee',
      shopeeOrderPush(test, 'SN-UNPAID', 'UNPAID'),
    ).expect(200);
    expect((await findOrder(test, 'SHOPEE', 'SN-UNPAID'))?.status).toBe(
      'PENDING',
    );
    // Not picked by the job, so unpaid orders never use up its batch
    expect((await sweep(later(3))).checked).toBe(0);
    await sweep(later(60));
    // And a direct purchase is refused too
    const order = await findOrder(test, 'SHOPEE', 'SN-UNPAID');
    const [esim] = await esimsOfOrder(test, order!.id);
    expect(await test.get(EsimPurchaseService).buy(esim.id)).toBe('SKIPPED');
    expect(test.provider.createCalls).toEqual([]);
  });

  it('an unpaid order is never timed out, even 25 hours later', async () => {
    addShopeeOrder(test, 'SN-UNPAID-OLD', 'UNPAID', [[shopee[0], 2]]);
    await postPush(
      test,
      'shopee',
      shopeeOrderPush(test, 'SN-UNPAID-OLD', 'UNPAID'),
    ).expect(200);
    expect((await sweep(later(25 * 60))).timedOut).toBe(0);
    const order = await findOrder(test, 'SHOPEE', 'SN-UNPAID-OLD');
    expect(
      (await esimsOfOrder(test, order!.id)).map((esim) => esim.status),
    ).toEqual(['PENDING', 'PENDING']);
  });

  it('O29 esimSync_batchCap: at most 50 eSIMs a round', async () => {
    addShopeeOrder(test, 'SN-O29', 'UNPAID', [[shopee[0], 60]]);
    await postPush(
      test,
      'shopee',
      shopeeOrderPush(test, 'SN-O29', 'UNPAID'),
    ).expect(200);
    const order = await findOrder(test, 'SHOPEE', 'SN-O29');
    await test.prisma.order.update({
      where: { id: order!.id },
      data: { status: 'PROCESSING' },
    });
    const report = await sweep(later(3));
    expect(report.checked).toBe(50);
    expect(test.provider.createCalls).toHaveLength(50);
  }, 60_000);

  it('O38 esimSync_roundTimeCap: a slow round stops before its lock runs out; the rest is bought next round', async () => {
    addShopeeOrder(test, 'SN-O38', 'UNPAID', [[shopee[0], 3]]);
    await postPush(
      test,
      'shopee',
      shopeeOrderPush(test, 'SN-O38', 'UNPAID'),
    ).expect(200);
    const order = await findOrder(test, 'SHOPEE', 'SN-O38');
    await test.prisma.order.update({
      where: { id: order!.id },
      data: { status: 'PROCESSING' },
    });
    const sweepTime = later(3);

    // The provider is so slow that the first purchase uses up the round's time
    const realNow = Date.now.bind(Date);
    let minutesPassed = 0;
    const createOrder = test.provider.createOrder.bind(test.provider);
    const slowProvider = vi
      .spyOn(test.provider, 'createOrder')
      .mockImplementation(async (createRequest) => {
        const answer = await createOrder(createRequest);
        minutesPassed = 9;
        return answer;
      });
    const clock = vi
      .spyOn(Date, 'now')
      .mockImplementation(() => realNow() + minutesPassed * 60_000);
    const slowRound = await sweep(sweepTime);
    clock.mockRestore();
    slowProvider.mockRestore();

    expect(slowRound.checked).toBe(1);
    expect(test.provider.createCalls).toHaveLength(1);
    await sweep(sweepTime);
    expect(test.provider.createCalls).toHaveLength(3);
  });
});
