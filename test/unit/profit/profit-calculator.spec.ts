import {
  calculateOrderProfit,
  type ProfitOrder,
} from '../../../src/modules/profit/helpers/profit-calculator.js';

/** Brief catalogue numbers: cost 2.88 USD, rate 4.00, sold at 17.28 MYR */
function order(
  overrides: Partial<ProfitOrder> = {},
  esims: ProfitOrder['items'][0]['esims'] = [],
): ProfitOrder {
  const units = esims.length > 0 ? esims : [{ issued: true, refund: null }];
  return {
    status: 'COMPLETE',
    channelCurrency: 'MYR',
    providerCurrency: 'USD',
    exchangeRate: '4',
    buyerTotal: (17.28 * units.length).toFixed(2),
    channelPayout: null,
    items: [
      {
        destination: 'CN',
        buyerPrice: '17.28',
        quantity: units.length,
        providerCost: '2.88',
        esims: units,
      },
    ],
    ...overrides,
  };
}

describe('calculateOrderProfit', () => {
  it('F2 not settled: buyer total - cost', () => {
    expect(calculateOrderProfit(order())).toMatchObject({
      revenue: { source: 'BUYER_TOTAL', amount: '17.28' },
      providerCost: '2.88',
      providerCostConverted: '11.52',
      profit: '5.76',
      final: true,
    });
  });

  it('F1 settled: the payout is used and buyer refunds are not subtracted again', () => {
    const refunded = [
      { issued: true, refund: null },
      {
        issued: true,
        refund: { buyerRefund: '17.28', providerRefund: '2.88' },
      },
    ];
    const result = calculateOrderProfit(
      order({ channelPayout: '15.00' }, refunded),
    );
    expect(result.revenue).toEqual({ source: 'CHANNEL_PAYOUT', amount: '15' });
    expect(result.buyerRefunds).toBe('17.28');
    // 15.00 - 2 x 11.52 + 11.52
    expect(result.profit).toBe('3.48');
  });

  it('R1 refund before activation: refund and provider credit are kept apart', () => {
    const result = calculateOrderProfit(
      order({}, [
        {
          issued: true,
          refund: { buyerRefund: '17.28', providerRefund: '2.88' },
        },
      ]),
    );
    expect(result).toMatchObject({
      revenue: { amount: '0' },
      providerRefundConverted: '11.52',
      profit: '0',
      final: true,
    });
  });

  it('R2 refund after use with a partial credit', () => {
    const result = calculateOrderProfit(
      order({}, [
        {
          issued: true,
          refund: { buyerRefund: '8.64', providerRefund: '1.00' },
        },
      ]),
    );
    // 17.28 - 8.64 - 11.52 + 4.00
    expect(result.profit).toBe('1.12');
  });

  it('an order still buying its eSIMs, or not paid yet, is not final', () => {
    const buying = calculateOrderProfit(
      order({ status: 'PROCESSING' }, [
        { issued: true, refund: null },
        { issued: false, refund: null },
      ]),
    );
    // Only the issued eSIM costs anything so far, so the profit can still drop
    expect(buying).toMatchObject({ providerCost: '2.88', final: false });
    expect(buying.notes).toContain(
      'eSIMs still being bought: the cost is not complete yet',
    );
    expect(calculateOrderProfit(order({ status: 'PENDING' })).final).toBe(
      false,
    );
  });

  it('R9 a missing credit is pending, 0 is final, an eSIM never bought needs none', () => {
    const missing = calculateOrderProfit(
      order({}, [
        {
          issued: true,
          refund: { buyerRefund: '17.28', providerRefund: null },
        },
      ]),
    );
    expect(missing.final).toBe(false);
    const zero = calculateOrderProfit(
      order({}, [
        { issued: true, refund: { buyerRefund: '17.28', providerRefund: '0' } },
      ]),
    );
    expect(zero).toMatchObject({ final: true, profit: '-11.52' });
    const neverBought = calculateOrderProfit(
      order({}, [
        {
          issued: false,
          refund: { buyerRefund: '17.28', providerRefund: null },
        },
      ]),
    );
    expect(neverBought).toMatchObject({
      final: true,
      profit: '0',
      providerCost: '0',
    });
  });

  it('F3 uses the order rate, so a later rate change changes nothing', () => {
    expect(
      calculateOrderProfit(order({ exchangeRate: '4.5' }))
        .providerCostConverted,
    ).toBe('12.96');
    expect(calculateOrderProfit(order()).providerCostConverted).toBe('11.52');
  });

  it('cancelled or unpaid orders have no revenue; an eSIM issued after cancelling still costs', () => {
    const cancelled = calculateOrderProfit(
      order({ status: 'VOID' }, [{ issued: true, refund: null }]),
    );
    expect(cancelled).toMatchObject({
      revenue: { source: 'NONE', amount: '0' },
      profit: '-11.52',
    });
    expect(
      calculateOrderProfit(
        order({ status: 'PENDING' }, [{ issued: false, refund: null }]),
      ).profit,
    ).toBe('0');
  });

  it('splits revenue over items so the report adds up', () => {
    const result = calculateOrderProfit({
      ...order(),
      buyerTotal: '30.00',
      items: [
        {
          destination: 'CN',
          buyerPrice: '10',
          quantity: 1,
          providerCost: '1',
          esims: [{ issued: true, refund: null }],
        },
        {
          destination: 'JP',
          buyerPrice: '20',
          quantity: 1,
          providerCost: '2',
          esims: [{ issued: true, refund: null }],
        },
      ],
    });
    expect(result.items.map((item) => item.revenue.toFixed())).toEqual([
      '10',
      '20',
    ]);
    const itemProfit = result.items.reduce(
      (total, item) => total + Number(item.profit),
      0,
    );
    expect(itemProfit).toBeCloseTo(Number(result.profit), 10);
  });
});

/**
 * The refund cases of requirement 4, on an order of 3 eSIMs. Every expected
 * value is worked out by hand, not by the code under test: one eSIM costs
 * 2.88 USD x 4.00 = 11.52 MYR and sells at 17.28 MYR, so 5.76 MYR profit;
 * the buyer paid 51.84. Half of the price is 8.64 MYR, half of the cost 1.44 USD.
 */
describe('refund cases worked out by hand (3 eSIMs)', () => {
  const kept = { issued: true, refund: null };
  const refunded = (
    buyerRefund: string,
    providerRefund: string | null,
    issued = true,
  ) => ({ issued, refund: { buyerRefund, providerRefund } });

  it.each([
    // 51.84 - 0 - 34.56 + 0
    ['no refund', [kept, kept, kept], '17.28', ['5.76', '5.76', '5.76'], true],
    // 51.84 - 17.28 - 23.04 (only 2 bought) + 0
    [
      'refunded before we bought it',
      [refunded('17.28', null, false), kept, kept],
      '11.52',
      ['0', '5.76', '5.76'],
      true,
    ],
    // 51.84 - 17.28 - 34.56 + 11.52
    [
      'before activation, provider gives all back',
      [refunded('17.28', '2.88'), kept, kept],
      '11.52',
      ['0', '5.76', '5.76'],
      true,
    ],
    // 51.84 - 8.64 - 34.56 + 5.76; eSIM 1: 17.28 - 8.64 - 11.52 + 5.76
    [
      'after a few days of use, both give half back',
      [refunded('8.64', '1.44'), kept, kept],
      '14.4',
      ['2.88', '5.76', '5.76'],
      true,
    ],
    // 51.84 - 17.28 - 34.56 + 5.76; eSIM 1: 17.28 - 17.28 - 11.52 + 5.76
    [
      'buyer gets all, provider gives half',
      [refunded('17.28', '1.44'), kept, kept],
      '5.76',
      ['-5.76', '5.76', '5.76'],
      true,
    ],
    // 51.84 - 17.28 - 34.56 + 0
    [
      'buyer gets all, provider gives nothing',
      [refunded('17.28', '0'), kept, kept],
      '0',
      ['-11.52', '5.76', '5.76'],
      true,
    ],
    // counts as 0 until the admin enters the provider's amount
    [
      'provider amount not entered yet',
      [refunded('17.28', null), kept, kept],
      '0',
      ['-11.52', '5.76', '5.76'],
      false,
    ],
  ] as const)('%s', (_case, esims, profit, esimProfits, final) => {
    const result = calculateOrderProfit(order({}, [...esims]));
    expect(result.buyerTotal).toBe('51.84');
    expect(result.profit).toBe(profit);
    expect(result.final).toBe(final);
    expect(result.esims.map((esim) => esim.profit)).toEqual(esimProfits);
    // Adding up per eSIM gives the order profit
    const sum = result.esims.reduce(
      (total, esim) => total + Number(esim.profit),
      0,
    );
    expect(sum).toBeCloseTo(Number(profit), 10);
  });

  it('whole order refunded before activation, provider gives all back', () => {
    // 51.84 - 51.84 - 34.56 + 34.56
    const all = refunded('17.28', '2.88');
    const result = calculateOrderProfit(
      order({ status: 'VOID' }, [all, all, all]),
    );
    expect(result.profit).toBe('0');
    expect(result.esims.map((esim) => esim.profit)).toEqual(['0', '0', '0']);
  });

  it('Shopee settled: what Shopee paid replaces the buyer total and refunds', () => {
    // Shopee paid 31.10 (refund and fees already taken out): 31.10 - 34.56 + 11.52
    const result = calculateOrderProfit(
      order({ channelPayout: '31.10' }, [
        refunded('17.28', '2.88'),
        kept,
        kept,
      ]),
    );
    expect(result.revenue).toMatchObject({
      source: 'CHANNEL_PAYOUT',
      amount: '31.1',
    });
    expect(result.profit).toBe('8.06');
    expect(result.esims.map((esim) => esim.profit)).toEqual([null, null, null]);
  });
});
