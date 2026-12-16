import { calculateBuyerPrice } from '../../../src/modules/pricing/helpers/buyer-price.js';

const brief = { exchangeRate: '4.00', markup: '1.5', channelCurrency: 'MYR' };

describe('calculateBuyerPrice', () => {
  it.each([
    ['2.88', '17.28'],
    ['18.98', '113.88'],
    ['9.14', '54.84'],
    ['58.50', '351.00'],
    ['1.22', '7.32'],
    ['38.40', '230.40'],
  ])(
    'prices the README example cost %s USD at %s MYR',
    (providerCost, expected) => {
      expect(calculateBuyerPrice({ ...brief, providerCost }).toFixed(2)).toBe(
        expected,
      );
    },
  );

  it('rounds once at the end with HALF_EVEN', () => {
    // 0.0125 x 4 x 1.5 = 0.075 -> 0.08 (7 is odd, round up); 0.0175 x 6 = 0.105 -> 0.10
    expect(
      calculateBuyerPrice({ ...brief, providerCost: '0.0125' }).toFixed(2),
    ).toBe('0.08');
    expect(
      calculateBuyerPrice({ ...brief, providerCost: '0.0175' }).toFixed(2),
    ).toBe('0.10');
  });

  it('uses the manual price when an admin set one', () => {
    const price = calculateBuyerPrice({
      ...brief,
      providerCost: '2.88',
      manualBuyerPrice: '19.9',
    });
    expect(price.toFixed(2)).toBe('19.90');
  });

  it('follows the configured rate and markup', () => {
    const price = calculateBuyerPrice({
      providerCost: '2.88',
      exchangeRate: '4.25',
      markup: '1.3',
      channelCurrency: 'MYR',
    });
    expect(price.toFixed(2)).toBe('15.91');
  });
});
