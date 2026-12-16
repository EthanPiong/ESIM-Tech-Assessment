import { toDecimal } from '../../../src/common/money/money.js';
import type { Channel } from '../../../src/generated/prisma/client.js';
import { CHANNEL_LISTING_RULES } from '../../../src/modules/channels/constants/channel-rules.js';
import { isUnlimitedTier } from '../../../src/modules/catalog/helpers/product-attributes.js';
import { loadBriefProducts } from '../../fixtures/brief-products.js';
import { MIN_DAY_OPTIONS } from '../../../src/modules/catalog/grouping/listing-options.js';
import {
  planListings,
  type GroupableProduct,
} from '../../../src/modules/catalog/grouping/listing-planner.js';

const products = loadBriefProducts();
const planFor = (channel: Channel, input: GroupableProduct[] = products) =>
  planListings(input, CHANNEL_LISTING_RULES[channel]);

describe('planListings on the brief catalogue', () => {
  it('L8: Shopee 34, Lazada 11, website 10 listings', () => {
    expect(planFor('SHOPEE').listings).toHaveLength(34);
    expect(planFor('LAZADA').listings).toHaveLength(11);
    expect(planFor('WEBSITE').listings).toHaveLength(10);
  });

  it.each(['SHOPEE', 'LAZADA', 'WEBSITE'] as const)(
    'L3: %s lists every product exactly once and drops none',
    (channel) => {
      const plan = planFor(channel);
      const listed = plan.listings.flatMap((listing) =>
        listing.products.map((product) => product.code),
      );
      expect(listed).toHaveLength(570);
      expect(new Set(listed).size).toBe(570);
      expect(plan.discarded).toEqual([]);
    },
  );

  it('L5: no Shopee listing goes above 7.00x and none above 50 variations', () => {
    for (const listing of planFor('SHOPEE').listings) {
      const prices = listing.products.map((product) => product.buyerPrice);
      const lowest = prices.reduce((min, price) =>
        price.lessThan(min) ? price : min,
      );
      const highest = prices.reduce((max, price) =>
        price.greaterThan(max) ? price : max,
      );
      expect(highest.lessThanOrEqualTo(lowest.times(7)), listing.name).toBe(
        true,
      );
      expect(listing.products.length).toBeLessThanOrEqual(50);
    }
  });

  it('L9: every listing has at least 2 day options', () => {
    for (const channel of ['SHOPEE', 'LAZADA', 'WEBSITE'] as const) {
      for (const listing of planFor(channel).listings) {
        const days = new Set(listing.products.map((product) => product.days));
        expect(days.size, listing.name).toBeGreaterThanOrEqual(MIN_DAY_OPTIONS);
      }
    }
  });

  it('L9: on Shopee, uncapped day passes never share a listing with GB tiers', () => {
    for (const listing of planFor('SHOPEE').listings) {
      const uncapped = listing.products.filter(
        (product) => product.type === 'DAILY_PACK' && product.dataGb === null,
      );
      expect([0, listing.products.length], listing.name).toContain(
        uncapped.length,
      );
    }
  });

  it('keeps HK-MO 100GB/Day with 3GB on Shopee only because it saves a listing', () => {
    const hongKongDaily = planFor('SHOPEE').listings.filter(
      (listing) =>
        listing.destination === 'HK-MO' && listing.type === 'DAILY_PACK',
    );
    expect(hongKongDaily).toHaveLength(4);
    expect(
      hongKongDaily.some((listing) => listing.products.some(isUnlimitedTier)),
    ).toBe(true);
  });

  it('L7: shuffled input gives the same plan', () => {
    const shuffled = [...products].sort(
      (left, right) =>
        ((left.code.length * 31 + left.days) % 7) -
          ((right.code.length * 31 + right.days) % 7) ||
        right.code.localeCompare(left.code),
    );
    const summary = (channel: Channel, input: GroupableProduct[]) =>
      planFor(channel, input).listings.map(
        (listing) =>
          `${listing.name}: ${listing.products.map((product) => product.code).join(',')}`,
      );
    expect(summary('SHOPEE', shuffled)).toEqual(summary('SHOPEE', products));
  });

  it('names listings in the README style', () => {
    const names = planFor('SHOPEE').listings.map((listing) => listing.name);
    expect(names).toContain('China Data Plan 1–5GB, 3–30 Days');
    expect(names).toContain('China Data Plan 10–50GB, 3–30 Days');
    expect(names).toContain('China Unlimited Data, 1–7 Days');
    expect(names).toContain('China Daily 1GB/2GB/3GB, 10–30 Days');
  });
});

describe('planListings price ratio boundary', () => {
  const pair = (cheap: string, dear: string): GroupableProduct[] =>
    [cheap, dear].map((price, index) => ({
      id: `P${index}`,
      code: `P${index}`,
      destination: 'HK-MO',
      type: 'DAILY_PACK',
      dataGb: 1,
      days: index + 1,
      buyerPrice: toDecimal(price),
    }));

  it('L5: exactly 7.00x (28.92 and 202.44 MYR) stays in one listing', () => {
    expect(planFor('SHOPEE', pair('28.92', '202.44')).listings).toHaveLength(1);
  });

  it('L5: 7.01x is split, and with one day option each the products are dropped', () => {
    const plan = planFor('SHOPEE', pair('28.92', '202.73'));
    expect(plan.listings).toHaveLength(0);
    expect(plan.discarded.map((item) => item.reason)).toEqual([
      expect.stringContaining('price ratio at most 7x'),
      expect.stringContaining('price ratio at most 7x'),
    ]);
  });

  it('the same pair is fine on Lazada', () => {
    expect(planFor('LAZADA', pair('28.92', '202.73')).listings).toHaveLength(1);
  });
});

describe('planListings on made-up grids', () => {
  /** Flat-priced China daily packs, one per data and days pair */
  const grid = (dataGbs: number[], days: number[]): GroupableProduct[] =>
    dataGbs.flatMap((dataGb) =>
      days.map((dayCount) => ({
        id: `${dataGb}GB-${dayCount}D`,
        code: `${dataGb}GB-${dayCount}D`,
        destination: 'CN',
        type: 'DAILY_PACK' as const,
        dataGb,
        days: dayCount,
        buyerPrice: toDecimal('10'),
      })),
    );
  const isFullRectangle = (listing: { products: GroupableProduct[] }) =>
    new Set(listing.products.map((product) => product.dataGb)).size *
      new Set(listing.products.map((product) => product.days)).size ===
    listing.products.length;

  it('two products with the same data and days: one is listed, the other discarded with the reason', () => {
    const twin = { ...grid([1], [3])[0], id: 'TWIN', code: 'ZZ-TWIN' };
    const plan = planFor('WEBSITE', [...grid([1, 2], [3, 5]), twin]);
    const listed = plan.listings.flatMap((listing) =>
      listing.products.map((product) => product.code),
    );
    expect(listed).toHaveLength(4);
    expect(listed).not.toContain('ZZ-TWIN');
    expect(plan.discarded).toEqual([
      { product: twin, reason: 'same data and days as 1GB-3D' },
    ]);
  });

  it('a grid with a missing cell is never one listing: every listing is a full rectangle', () => {
    const holed = grid([1, 2], [3, 5, 7]).filter(
      (product) => product.code !== '2GB-7D',
    );
    const plan = planFor('WEBSITE', holed);
    for (const listing of plan.listings)
      expect(isFullRectangle(listing), listing.name).toBe(true);
    const listedOrDiscarded =
      plan.listings.flatMap((listing) => listing.products).length +
      plan.discarded.length;
    expect(listedOrDiscarded).toBe(5);
  });

  it('51 products on a 50-SKU channel never become one listing', () => {
    const days = Array.from({ length: 17 }, (_, index) => index + 1);
    const plan = planListings(grid([1, 2, 3], days), {
      maxTiers: 2,
      maxVariations: 50,
      maxPriceRatio: null,
    });
    expect(plan.discarded).toEqual([]);
    expect(plan.listings.length).toBeGreaterThan(1);
    for (const listing of plan.listings)
      expect(listing.products.length).toBeLessThanOrEqual(50);
  });
});
