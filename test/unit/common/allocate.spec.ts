import {
  allocate,
  fromMinorUnits,
} from '../../../src/common/money/allocate.js';

const text = (values: { toFixed(digits: number): string }[]) =>
  values.map((value) => value.toFixed(2));

describe('allocate', () => {
  it('R8: 10.00 over 3 equal parts is 3.33 + 3.33 + 3.34', () => {
    expect(text(allocate('10.00', ['1', '1', '1'], 'MYR'))).toEqual([
      '3.33',
      '3.33',
      '3.34',
    ]);
  });

  it('follows the weights and always adds up to the total', () => {
    const parts = allocate('100', ['17.28', '17.28', '54.84'], 'MYR');
    expect(text(parts)).toEqual(['19.33', '19.33', '61.34']);
    expect(parts.reduce((sum, part) => sum.plus(part)).toFixed(2)).toBe(
      '100.00',
    );
  });

  it('splits evenly when all weights are zero', () => {
    expect(text(allocate('1', ['0', '0'], 'MYR'))).toEqual(['0.50', '0.50']);
  });

  it('returns nothing for no parts', () => {
    expect(allocate('1', [], 'MYR')).toEqual([]);
  });
});

describe('fromMinorUnits', () => {
  it('R7: 1999 cents is 19.99 MYR', () => {
    expect(fromMinorUnits(1999, 'MYR').toFixed(2)).toBe('19.99');
  });

  it('uses the currency digits', () => {
    expect(fromMinorUnits(10000, 'VND').toFixed(0)).toBe('10000');
  });
});
