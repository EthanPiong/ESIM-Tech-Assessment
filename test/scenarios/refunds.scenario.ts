import request from 'supertest';
import { roundToCurrency } from '../../src/common/money/money.js';
import {
  ADMIN_KEY,
  CHANNELS,
  ChannelOrders,
  refundAmount,
} from '../support/channel-orders.js';
import { esimsOfOrder } from '../support/order-helpers.js';
import { createTestApp, type TestApp } from '../support/test-app.js';
import { show, step } from './narrate.js';

/**
 * README "Refunds": the three cases on every channel. The buyer refund
 * comes from the channel; the provider credit is keyed in by the admin.
 */
const CASES = [
  {
    name: 'refund before activation (buyer ALL back, provider ALL back)',
    units: 1,
    buyerRefund: 'FULL',
    providerRefund: 'COST',
  },
  {
    name: 'refund after a few days of use (buyer HALF back, provider HALF back)',
    units: 1,
    buyerRefund: 'HALF',
    providerRefund: 'HALF_COST',
  },
  {
    name: 'refund 1 of 3 eSIMs (buyer ALL back, provider HALF back)',
    units: 3,
    buyerRefund: 'FULL',
    providerRefund: 'HALF_COST',
  },
] as const;

describe('scenario: refunds on every channel', () => {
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

  for (const refundCase of CASES) {
    it.each(CHANNELS)(`${refundCase.name} on %s`, async (channel) => {
      step(`${channel}: ${refundCase.name}`);
      const placed = await orders.placeOrder(channel, refundCase.units);
      const item = await test.prisma.orderItem.findFirstOrThrow({
        where: { orderId: placed.orderId },
      });
      const buyerRefund = refundAmount(
        item.buyerPrice,
        refundCase.buyerRefund,
        'MYR',
      );
      const providerRefund = refundAmount(
        item.providerCost,
        refundCase.providerRefund,
        'USD',
      );

      await orders.refundFirstEsim(placed, buyerRefund);
      await test.settle();
      const esims = await esimsOfOrder(test, placed.orderId);
      show(
        'eSIMs after the refund',
        esims.map((esim) => esim.status),
      );
      expect(esims.map((esim) => esim.status)).toEqual([
        'VOID',
        ...Array(refundCase.units - 1).fill('COMPLETE'),
      ]);

      const refundItem = await test.prisma.refundItem.findFirstOrThrow({
        where: { esimId: esims[0].id },
      });
      await request(server())
        .put(`/admin/refund-items/${refundItem.id}/provider-refund`)
        .set('x-admin-key', ADMIN_KEY)
        .send({ providerRefund })
        .expect(204);

      const view = await request(server())
        .get(`/orders/${placed.orderId}`)
        .expect(200);
      const shown = view.body.items
        .flatMap((line: { esims: { qrCode: string | null }[] }) => line.esims)
        .filter((esim: { qrCode: string | null }) => esim.qrCode !== null);
      show('QR codes the buyer still sees', shown.length);
      expect(shown).toHaveLength(refundCase.units - 1);

      const profit = await request(server())
        .get(`/orders/${placed.orderId}/profit`)
        .set('x-admin-key', ADMIN_KEY)
        .expect(200);
      const body = profit.body;
      const rate = body.exchangeRate;
      show(
        'one eSIM',
        `cost ${item.providerCost.toFixed(2)} USD x ${rate} = ${roundToCurrency(item.providerCost.times(rate), 'MYR').toFixed(2)} MYR, sold at ${item.buyerPrice.toFixed(2)} MYR`,
      );
      show('  what the buyer paid', `${body.buyerTotal} MYR`);
      show('- given back to buyer', `${body.buyerRefunds} MYR`);
      show(
        '- paid to provider',
        `${body.providerCost} USD x ${rate} = ${body.providerCostConverted} MYR`,
      );
      show(
        '+ provider gave back',
        `${body.providerRefund} USD x ${rate} = ${body.providerRefundConverted} MYR`,
      );
      show('= profit', `${body.profit} MYR (final: ${body.final})`);
      show(
        'per eSIM profit',
        body.esims
          .map((esim: { profit: string }) => `${esim.profit}`)
          .join(' + '),
      );
      expect(
        roundToCurrency(body.buyerTotal, 'MYR')
          .minus(body.buyerRefunds)
          .minus(body.providerCostConverted)
          .plus(body.providerRefundConverted)
          .toFixed(),
      ).toBe(body.profit);
      expect(profit.body.final).toBe(true);
    });
  }
});
