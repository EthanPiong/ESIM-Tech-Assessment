import request from 'supertest';
import { EsimSyncService } from '../../src/modules/esim/esim-sync.service.js';
import {
  addLazadaOrder,
  esimsOfOrder,
  findOrder,
  later,
  postProviderEvent,
  postPush,
  soldVariations,
} from '../support/order-helpers.js';
import { createTestApp, type TestApp } from '../support/test-app.js';
import { show, step } from './narrate.js';

/**
 * README "Incoming orders" failure paths: an eSIM the provider could not
 * issue (5044), a request that timed out, and a permanent failure, each
 * on its own eSIM so the rest of the order goes on.
 */
describe('scenario: failures and the sync job', () => {
  let test: TestApp;

  beforeAll(async () => {
    test = await createTestApp();
  });

  afterAll(async () => {
    await test.app.close();
  });

  async function lazadaOrder(orderId: number, units: number) {
    const [variation] = await soldVariations(test, 'LAZADA', 1);
    addLazadaOrder(
      test,
      orderId,
      'pending',
      Array.from({ length: units }, () => variation),
    );
    await postPush(
      test,
      'lazada',
      test.lazada.signedPush({
        message_type: 0,
        data: { trade_order_id: String(orderId) },
      }),
    ).expect(200);
    await test.settle();
    return (await findOrder(test, 'LAZADA', String(orderId)))!;
  }

  async function showEsims(orderId: string) {
    const esims = await esimsOfOrder(test, orderId);
    show(
      'eSIMs',
      esims.map((esim) =>
        [esim.status, esim.failureReason].filter(Boolean).join(' '),
      ),
    );
    return esims;
  }

  it('5044 and a timeout are retried by the sweep; one eSIM each in the end', async () => {
    step('Lazada order of 3: eSIM 2 times out at the provider');
    test.provider.nextCreateResults.push(
      { outcome: 'ACCEPTED', providerRef: 'unused' },
      { outcome: 'RETRYABLE', code: '0429' },
    );
    const order = await lazadaOrder(910001, 3);
    const esims = await showEsims(order.id);

    step('Provider webhooks: eSIM 1 issued, eSIM 3 failed with 5044');
    await postProviderEvent(test, test.provider.issue(esims[0].id));
    await postProviderEvent(test, test.provider.fail(esims[2].id, '5044'));
    await test.settle();
    await showEsims(order.id);
    show('Lazada lines delivered', test.lazada.delivered.length);

    step('Sync job 11 minutes later: resend eSIM 2, buy eSIM 3 again');
    await test.get(EsimSyncService).sweep(later(11));
    const after = await showEsims(order.id);
    const keys = test.provider.createCalls.map((call) => call.providerKey);
    show(
      'eSIM 2 sent with same key',
      keys.filter((key) => key === esims[1].providerKey).length,
    );
    show('eSIM 3 new key', after[2].providerKey !== esims[2].providerKey);
    expect(keys.filter((key) => key === esims[1].providerKey)).toHaveLength(2);
    expect(after[2].providerKey).not.toBe(esims[2].providerKey);

    step('Provider issues both; the order completes');
    await postProviderEvent(test, test.provider.issue(after[1].id));
    await postProviderEvent(test, test.provider.issue(after[2].id));
    await test.settle();
    const final = await showEsims(order.id);
    const stored = await findOrder(test, 'LAZADA', '910001');
    show('order status', stored!.status);
    expect(final.map((esim) => esim.status)).toEqual([
      'COMPLETE',
      'COMPLETE',
      'COMPLETE',
    ]);
    expect(stored!.status).toBe('COMPLETE');
  });

  it('a permanent failure leaves the order PARTIAL with its reason', async () => {
    test.provider.reset();
    step('Lazada order of 2: eSIM 2 is refused with 5013 (not retried)');
    test.provider.nextCreateResults.push(
      { outcome: 'ACCEPTED', providerRef: 'unused' },
      { outcome: 'REJECTED', code: '5013' },
    );
    const order = await lazadaOrder(910002, 2);
    const [first] = await showEsims(order.id);
    await postProviderEvent(test, test.provider.issue(first.id));
    await test.settle();
    await test.get(EsimSyncService).sweep(later(11));
    const stored = await findOrder(test, 'LAZADA', '910002');
    show('order', `${stored!.status}: ${stored!.failureReason}`);
    expect(stored).toMatchObject({
      status: 'PARTIAL',
      failureReason: '1 of 2 eSIMs failed',
    });

    step(
      'GET /orders/:id shows the order and the failed eSIM with their reasons',
    );
    const shown = await request(test.app.getHttpServer())
      .get(`/orders/${order.id}`)
      .expect(200);
    const esims = shown.body.items.flatMap(
      (item: { esims: { status: string; failureReason: string | null }[] }) =>
        item.esims,
    );
    show(
      'eSIMs',
      esims.map((esim: { status: string; failureReason: string | null }) =>
        [esim.status, esim.failureReason].filter(Boolean).join(' '),
      ),
    );
    expect(shown.body.failureReason).toBe('1 of 2 eSIMs failed');
    expect(esims).toContainEqual(
      expect.objectContaining({ status: 'FAILURE', failureReason: '5013' }),
    );
  });
});
