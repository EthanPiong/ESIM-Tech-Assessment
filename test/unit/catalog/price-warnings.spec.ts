import { toDecimal } from '../../../src/common/money/money.js';
import {
  findPriceWarnings,
  type PricedOption,
} from '../../../src/modules/catalog/grouping/price-warnings.js';

const option = (
  productCode: string,
  dataGb: number | null,
  days: number,
  buyerPrice: string,
  cost = '1.00',
): PricedOption => ({
  productCode,
  type: 'DATA_PACK',
  dataGb,
  days,
  buyerPrice: toDecimal(buyerPrice),
  cost: toDecimal(cost),
});

describe('findPriceWarnings', () => {
  it('finds nothing when more data or more days never costs less', () => {
    expect(
      findPriceWarnings([
        option('A', 1, 5, '7.00'),
        option('B', 1, 7, '8.40'),
        option('C', 3, 5, '9.00'),
        option('D', 3, 7, '9.00'),
      ]),
    ).toEqual([]);
  });

  it('flags the brief data: China 1GB costs more for 5 days than for 7', () => {
    expect(
      findPriceWarnings([
        option('CN-1GB-5D', 1, 5, '8.76', '5.84'),
        option('CN-1GB-7D', 1, 7, '8.40', '5.60'),
      ]),
    ).toEqual([
      {
        code: 'PRICE_INVERSION',
        message:
          '1GB 5 Days (CN-1GB-5D) at 8.76 costs more than 1GB 7 Days (CN-1GB-7D) at 8.40',
        productCodes: ['CN-1GB-5D', 'CN-1GB-7D'],
      },
    ]);
  });

  it('flags less data for the same days costing more; unlimited is the most data', () => {
    const warnings = findPriceWarnings([
      option('SMALL', 3, 7, '20.00'),
      option('UNLIMITED', null, 7, '19.00'),
    ]);
    expect(warnings.map((warning) => warning.code)).toEqual([
      'PRICE_INVERSION',
    ]);
  });

  it('does not compare options that trade data for days', () => {
    expect(
      findPriceWarnings([
        option('A', 1, 30, '20.00'),
        option('B', 10, 3, '15.00'),
      ]),
    ).toEqual([]);
  });

  it('flags a price below cost', () => {
    expect(findPriceWarnings([option('A', 1, 5, '5.00', '5.84')])).toEqual([
      {
        code: 'BELOW_COST',
        message: '1GB 5 Days (A) at 5.00 is below its cost 5.84',
        productCodes: ['A'],
      },
    ]);
  });

  it('a price equal to cost is not below it', () => {
    expect(findPriceWarnings([option('A', 1, 5, '5.84', '5.84')])).toEqual([]);
  });
});
