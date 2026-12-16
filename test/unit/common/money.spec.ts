import {
  currencyMinorUnits,
  isKnownCurrency,
} from '../../../src/common/money/currency.js';
import {
  formatAmount,
  roundToCurrency,
  toDecimal,
} from '../../../src/common/money/money.js';

describe('currency minor units', () => {
  it('follows ISO 4217, not Intl, for IDR', () => {
    expect(currencyMinorUnits('IDR')).toBe(2);
  });

  it('knows zero- and three-digit currencies', () => {
    expect(currencyMinorUnits('VND')).toBe(0);
    expect(currencyMinorUnits('JPY')).toBe(0);
    expect(currencyMinorUnits('BHD')).toBe(3);
  });

  it('refuses an unknown code instead of guessing', () => {
    expect(isKnownCurrency('XYZ')).toBe(false);
    expect(() => currencyMinorUnits('XYZ')).toThrow(/Unknown currency/);
  });
});

describe('roundToCurrency', () => {
  it.each([
    ['0.125', '0.12'],
    ['0.135', '0.14'],
    ['2.675', '2.68'],
    ['-0.125', '-0.12'],
  ])('rounds %s half-even to %s', (input, expected) => {
    expect(roundToCurrency(input, 'MYR').toFixed(2)).toBe(expected);
  });

  it('rounds to the currency digits', () => {
    expect(roundToCurrency('1234.5', 'VND').toFixed()).toBe('1234');
    expect(roundToCurrency('1.23456', 'BHD').toFixed(3)).toBe('1.235');
  });

  it('prices the brief example exactly: 2.88 USD x 4.00 x 1.5 = 17.28 MYR', () => {
    const price = toDecimal('2.88').times('4.00').times('1.5');
    expect(formatAmount(price, 'MYR')).toBe('17.28');
  });

  it('avoids float error: 0.1 + 0.2 is exactly 0.3', () => {
    expect(toDecimal('0.1').plus('0.2').equals('0.3')).toBe(true);
  });
});
