import request from 'supertest';
import type { Channel } from '../../src/generated/prisma/client.js';
import { PriceSyncService } from '../../src/modules/pricing/price-sync.service.js';
import { PricingService } from '../../src/modules/pricing/pricing.service.js';
import { ADMIN_KEY } from '../support/channel-orders.js';
import { createTestApp, type TestApp } from '../support/test-app.js';
import { show, step } from './narrate.js';

/**
 * README "Pricing": an admin price above Shopee's 7x is refused, exactly
 * 7x is accepted, the same price is fine on Lazada; price and rate
 * changes are pushed in the background and read back from the channel.
 */
describe('scenario: price changes and price sync', () => {
  let test: TestApp;
  const server = () => test.app.getHttpServer();
  const sync = () => test.get(PriceSyncService);

  beforeAll(async () => {
    test = await createTestApp();
  });

  afterAll(async () => {
    await test.app.close();
  });

  async function syncUntilDone(): Promise<number> {
    let pushed = 0;
    for (let round = 0; round < 10; round++) {
      const report = await sync().syncRound();
      pushed += report.pushed;
      if (report.listings === 0) return pushed;
    }
    throw new Error('price sync did not settle');
  }

  /** The first listing of the channel, its variations priced, highest first */
  async function pricedListing(channel: Channel) {
    const listing = await test.prisma.listing.findFirstOrThrow({
      where: { channel, variations: { some: {} } },
      include: { variations: { include: { product: true } } },
      orderBy: { name: 'asc' },
    });
    const pricing = await test
      .get(PricingService)
      .loadChannelPricing(channel, ['USD']);
    const priced = listing.variations
      .map((variation) => ({
        id: variation.id,
        price: pricing.buyerPrice(
          variation.product,
          variation.manualBuyerPrice,
        ),
      }))
      .sort((left, right) => right.price.comparedTo(left.price));
    return { listing, highest: priced[0], lowest: priced.at(-1)!.price };
  }

  const setPrice = (
    variationId: string,
    manualBuyerPrice: string | null,
    confirmWarnings: string[] = [],
  ) =>
    request(server())
      .put(`/admin/variations/${variationId}/price`)
      .set('x-admin-key', ADMIN_KEY)
      .send({ manualBuyerPrice, confirmWarnings });

  it('first sync pushes every Shopee and Lazada listing', async () => {
    step('Price sync job: push every listing, read the prices back');
    const pushed = await syncUntilDone();
    show('listings pushed', pushed);
    expect(pushed).toBeGreaterThan(0);
  });

  it('Shopee 7x rule on a manual price', async () => {
    const { listing, highest, lowest } = await pricedListing('SHOPEE');
    step(`Shopee "${listing.name}": lowest ${lowest.toFixed(2)} MYR`);
    const over = lowest.times(7).plus('0.01').toFixed(2);
    const refused = await setPrice(highest.id, over).expect(422);
    show(`set ${over} MYR`, `422 ${refused.body.message}`);

    const atLimit = lowest.times(7).toFixed(2);
    const updates = test.shopee.priceUpdates.length;
    await setPrice(highest.id, atLimit).expect(200);
    show(`set ${atLimit} MYR (7.00x)`, '200 saved');
    await test.settle();
    const stored = await test.prisma.variation.findUniqueOrThrow({
      where: { id: highest.id },
    });
    show('pushed to Shopee', test.shopee.priceUpdates.length - updates);
    show('price read back', `${stored.channelBuyerPrice?.toFixed(2)} MYR`);
    expect(stored.channelBuyerPrice?.toFixed(2)).toBe(atLimit);

    await setPrice(highest.id, null).expect(200);
    await test.settle();
  });

  it('Lazada has no price ratio limit; a price that looks wrong needs a named confirmation', async () => {
    const { listing, highest, lowest } = await pricedListing('LAZADA');
    const far = lowest.times(20).toFixed(2);
    step(
      `Lazada "${listing.name}": set the most expensive option to ${far} (20x the lowest)`,
    );
    const codes = (response: { body: { warnings: { code: string }[] } }) => [
      ...new Set(response.body.warnings.map((warning) => warning.code)),
    ];
    const warned = await setPrice(highest.id, far).expect(409);
    show('409, not saved', warned.body.message);
    expect(codes(warned)).toEqual(['BELOW_COST', 'PRICE_INVERSION']);

    step('Admin confirms only PRICE_INVERSION: BELOW_COST still stops it');
    const partly = await setPrice(highest.id, far, ['PRICE_INVERSION']);
    expect(partly.status).toBe(409);
    expect(codes(partly)).toEqual(['BELOW_COST']);
    show('409, not saved', 'BELOW_COST is not confirmed');

    step('Admin names both: confirmWarnings ["BELOW_COST", "PRICE_INVERSION"]');
    const saved = await setPrice(highest.id, far, [
      'BELOW_COST',
      'PRICE_INVERSION',
    ]).expect(200);
    show('200 saved', `${saved.body.buyerPrice} MYR, no 7x rule on Lazada`);
    await setPrice(highest.id, null).expect(200);
    await test.settle();
  });

  it('a new exchange rate reprices and pushes every listing once', async () => {
    step('Admin: USD -> MYR from 4.00 to 4.10');
    const updatesBefore = test.shopee.priceUpdates.length;
    const changed = await request(server())
      .put('/admin/exchange-rates')
      .set('x-admin-key', ADMIN_KEY)
      .send({ fromCurrency: 'USD', toCurrency: 'MYR', rate: '4.10' })
      .expect(200);
    show('listings breaking a rule', changed.body.brokenListings.length);
    await test.settle();
    await syncUntilDone();
    const shopeeUpdates = test.shopee.priceUpdates.slice(updatesBefore);
    const shopeeListings = await test.prisma.listing.count({
      where: { channel: 'SHOPEE' },
    });
    show(
      'Shopee listings repriced',
      `${shopeeUpdates.length} of ${shopeeListings}`,
    );
    expect(shopeeUpdates).toHaveLength(shopeeListings);
    expect(new Set(shopeeUpdates.map((update) => update.itemId)).size).toBe(
      shopeeListings,
    );
    const again = await sync().syncRound();
    show('second round', again);
    expect(again).toEqual({ listings: 0, pushed: 0, failed: 0 });

    await request(server())
      .put('/admin/exchange-rates')
      .set('x-admin-key', ADMIN_KEY)
      .send({ fromCurrency: 'USD', toCurrency: 'MYR', rate: '4.00' })
      .expect(200);
    await test.settle();
    await syncUntilDone();
  }, 60_000);
});
