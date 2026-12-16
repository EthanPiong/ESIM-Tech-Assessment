import { toDecimal } from '../../../src/common/money/money.js';
import { CHANNEL_LISTING_RULES } from '../../../src/modules/channels/constants/channel-rules.js';
import {
  findListingViolations,
  findRepeatedProducts,
  type CheckedListing,
  type CheckedVariation,
} from '../../../src/modules/catalog/grouping/listing-checker.js';

function variation(
  dataGb: number | null,
  days: number,
  price: string,
): CheckedVariation {
  return {
    productId: `${dataGb}-${days}`,
    productCode: `CODE-${dataGb}-${days}`,
    destination: 'CN',
    type: 'DAILY_PACK',
    dataGb,
    days,
    buyerPrice: toDecimal(price),
  };
}

const shopee = CHANNEL_LISTING_RULES.SHOPEE;
const lazada = CHANNEL_LISTING_RULES.LAZADA;

describe('findListingViolations', () => {
  it('accepts a full grid within limits', () => {
    const listing: CheckedListing = {
      name: 'ok',
      variations: [
        variation(1, 1, '10'),
        variation(1, 2, '20'),
        variation(2, 1, '15'),
        variation(2, 2, '30'),
      ],
    };
    expect(findListingViolations(listing, shopee)).toEqual([]);
  });

  it('L5: allows exactly 7.00x and rejects 7.01x', () => {
    const exact = {
      name: 'exact',
      variations: [variation(1, 1, '28.92'), variation(1, 2, '202.44')],
    };
    const above = {
      name: 'above',
      variations: [variation(1, 1, '28.92'), variation(1, 2, '202.73')],
    };
    expect(findListingViolations(exact, shopee)).toEqual([]);
    expect(findListingViolations(above, shopee)).toEqual([
      'price ratio 7.0100x (28.92 to 202.73) is above 7x',
    ]);
  });

  it('L6: the same prices pass on Lazada', () => {
    const above = {
      name: 'above',
      variations: [variation(1, 1, '28.92'), variation(1, 2, '202.73')],
    };
    expect(findListingViolations(above, lazada)).toEqual([]);
  });

  it('finds a missing grid cell, a repeated combination and a single day option', () => {
    expect(
      findListingViolations(
        {
          name: 'gap',
          variations: [
            variation(1, 1, '1'),
            variation(1, 2, '1'),
            variation(2, 1, '1'),
          ],
        },
        lazada,
      ),
    ).toEqual(['is not a full grid: 2 data x 2 day options but 3 variations']);
    expect(
      findListingViolations(
        {
          name: 'twice',
          variations: [variation(1, 1, '1'), variation(1, 1, '1')],
        },
        lazada,
      ),
    ).toEqual(
      expect.arrayContaining([
        'repeats data 1 x 1 days',
        'has 1 day option, needs at least 2',
      ]),
    );
  });

  it('counts variations against the limit', () => {
    const variations = Array.from({ length: 51 }, (_, index) =>
      variation(1, index + 1, '1'),
    );
    expect(findListingViolations({ name: 'big', variations }, shopee)).toEqual([
      'has 51 variations, limit 50',
    ]);
  });

  it('refuses a listing that mixes destinations', () => {
    const listing = {
      name: 'mixed',
      variations: [
        variation(1, 1, '1'),
        { ...variation(1, 2, '1'), destination: 'TH' },
      ],
    };
    expect(findListingViolations(listing, lazada)).toEqual([
      'mixes destinations or types: CN DAILY_PACK, TH DAILY_PACK',
    ]);
  });
});

describe('findRepeatedProducts', () => {
  it('reports a product listed twice on one channel', () => {
    const shared = variation(1, 1, '1');
    expect(
      findRepeatedProducts([
        { name: 'A', variations: [shared] },
        { name: 'B', variations: [shared] },
      ]),
    ).toEqual(['CODE-1-1 is in both "A" and "B"']);
  });
});
