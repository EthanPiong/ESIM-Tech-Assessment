import {
  calculateOrderProfit,
  type ProfitOrder,
} from '../../../src/modules/profit/helpers/profit-calculator.js';
import { buildProfitReport } from '../../../src/modules/profit/helpers/profit-report.js';

const base: ProfitOrder = {
  status: 'COMPLETE',
  channelCurrency: 'MYR',
  providerCurrency: 'USD',
  exchangeRate: '4',
  buyerTotal: '17.28',
  channelPayout: null,
  items: [
    {
      destination: 'CN',
      buyerPrice: '17.28',
      quantity: 1,
      providerCost: '2.88',
      esims: [{ issued: true, refund: null }],
    },
  ],
};

describe('buildProfitReport', () => {
  it('groups by local day, channel, destination and currency, with a refund rate', () => {
    const refunded: ProfitOrder = {
      ...base,
      items: [
        {
          ...base.items[0],
          esims: [
            {
              issued: true,
              refund: { buyerRefund: '17.28', providerRefund: '2.88' },
            },
          ],
        },
      ],
    };
    const rows = buildProfitReport(
      [
        // 23:30 UTC on the 14th is the 15th in Kuala Lumpur
        {
          orderTime: new Date('2026-12-14T23:30:00Z'),
          channel: 'SHOPEE',
          profit: calculateOrderProfit(base),
        },
        {
          orderTime: new Date('2026-12-15T03:00:00Z'),
          channel: 'SHOPEE',
          profit: calculateOrderProfit(refunded),
        },
        {
          orderTime: new Date('2026-12-15T03:00:00Z'),
          channel: 'LAZADA',
          profit: calculateOrderProfit(base),
        },
        {
          orderTime: new Date('2026-12-15T03:00:00Z'),
          channel: 'SHOPEE',
          profit: calculateOrderProfit({
            ...base,
            channelCurrency: 'SGD',
            exchangeRate: '1.35',
          }),
        },
      ],
      'Asia/Kuala_Lumpur',
    );
    expect(rows).toEqual([
      expect.objectContaining({
        day: '2026-12-15',
        channel: 'LAZADA',
        destination: 'CN',
        currency: 'MYR',
        orders: 1,
        profit: '5.76',
      }),
      expect.objectContaining({
        day: '2026-12-15',
        channel: 'SHOPEE',
        currency: 'MYR',
        orders: 2,
        esimsSold: 2,
        esimsRefunded: 1,
        refundRate: '0.5000',
        revenue: '17.28',
        profit: '5.76',
      }),
      expect.objectContaining({
        channel: 'SHOPEE',
        currency: 'SGD',
        orders: 1,
      }),
    ]);
  });
});
