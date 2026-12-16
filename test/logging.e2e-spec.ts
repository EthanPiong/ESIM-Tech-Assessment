import {
  addLazadaOrder,
  esimsOfOrder,
  findOrder,
  newRequestId,
  postProviderEvent,
  postPush,
  postWebsiteOrder,
  soldVariations,
} from './support/order-helpers.js';
import { createTestApp, type TestApp } from './support/test-app.js';

/** T6 errorLogs_haveContext */
describe('logs', () => {
  let test: TestApp;

  beforeAll(async () => {
    test = await createTestApp({ captureLogs: true });
  });

  afterAll(async () => {
    await test.app.close();
  });

  it('a normal order writes nothing at the default level', async () => {
    const [website] = await soldVariations(test, 'WEBSITE', 1);
    test.logLines.length = 0;
    const requestId = await newRequestId(test);
    const answer = await postWebsiteOrder(test, {
      requestId,
      email: 'private.buyer@example.com',
      items: [{ variationRef: website.variationRef, quantity: 1 }],
    }).expect(201);
    await test.settle();
    const [esim] = await esimsOfOrder(test, answer.body.orderId);
    await postProviderEvent(test, test.provider.issue(esim.id));
    await test.settle();
    expect((await esimsOfOrder(test, answer.body.orderId))[0].status).toBe(
      'COMPLETE',
    );
    expect(test.logLines).toEqual([]);
  });

  it('a failed issue is one error line with requestId, orderId, esimId, stage and code; no secrets', async () => {
    const [lazada] = await soldVariations(test, 'LAZADA', 1);
    addLazadaOrder(test, 99001, 'pending', [lazada]);
    await postPush(
      test,
      'lazada',
      test.lazada.signedPush({
        message_type: 0,
        data: { trade_order_id: '99001' },
      }),
    ).expect(200);
    await test.settle();
    const order = await findOrder(test, 'LAZADA', '99001');
    const [esim] = await esimsOfOrder(test, order!.id);
    test.logLines.length = 0;

    await postProviderEvent(test, test.provider.fail(esim.id, '5044'));
    await test.settle();

    const errors = test.logLines
      .map((line) => JSON.parse(line))
      .filter((line) => line.level === 50);
    expect(errors).toEqual([
      expect.objectContaining({
        requestId: expect.any(String),
        orderId: order!.id,
        esimId: esim.id,
        stage: 'PROVIDER_CREATE',
        code: '5044',
        msg: 'eSIM purchase failed',
      }),
    ]);
  });

  it('never writes secrets, QR codes or buyer emails', () => {
    const everything = test.logLines.join('\n');
    for (const secret of [
      'private.buyer@example.com',
      'LPA:1$',
      'test-provider-secret',
      'test-shopee-partner-key',
      'test-lazada-app-secret',
      'test-admin-key-0000',
      'test-request-id-secret',
    ]) {
      expect(everything).not.toContain(secret);
    }
  });
});
