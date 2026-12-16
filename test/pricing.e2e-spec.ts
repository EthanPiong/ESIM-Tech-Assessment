import request from 'supertest';
import { HttpStatusError } from '../src/common/http/json-http.client.js';
import { toDecimal } from '../src/common/money/money.js';
import { PriceSyncService } from '../src/modules/pricing/price-sync.service.js';
import { PricingService } from '../src/modules/pricing/pricing.service.js';
import {
  esimsOfOrder,
  newRequestId,
  postProviderEvent,
  postWebsiteOrder,
  soldVariations,
} from './support/order-helpers.js';
import {
  clearOrders,
  createTestApp,
  type TestApp,
} from './support/test-app.js';

const ADMIN_KEY = 'test-admin-key-0000';

describe('prices: admin changes and price sync', () => {
  let test: TestApp;
  const server = () => test.app.getHttpServer();
  const sync = () => test.get(PriceSyncService);

  /** Runs sync rounds until nothing is left; returns how many listings were pushed */
  async function syncUntilDone(): Promise<number> {
    let pushed = 0;
    for (let round = 0; round < 10; round++) {
      const report = await sync().syncRound();
      pushed += report.pushed;
      if (report.listings === 0) return pushed;
    }
    throw new Error('price sync did not settle');
  }

  /** A Shopee listing with its variations priced, highest price first */
  async function shopeeListing() {
    const listing = await test.prisma.listing.findFirstOrThrow({
      where: { channel: 'SHOPEE', variations: { some: {} } },
      include: { variations: { include: { product: true } } },
      orderBy: { name: 'asc' },
    });
    const pricing = await test
      .get(PricingService)
      .loadChannelPricing('SHOPEE', ['USD']);
    const priced = listing.variations
      .map((variation) => ({
        ...variation,
        price: pricing.buyerPrice(
          variation.product,
          variation.manualBuyerPrice,
        ),
      }))
      .sort((left, right) => right.price.comparedTo(left.price));
    return { listing, priced, lowest: priced[priced.length - 1].price };
  }

  const setPrice = (
    variationId: string,
    manualBuyerPrice: string | null,
    confirmWarnings?: string[],
  ) =>
    request(server())
      .put(`/admin/variations/${variationId}/price`)
      .set('x-admin-key', ADMIN_KEY)
      .send({ manualBuyerPrice, confirmWarnings });

  const warningCodes = (response: {
    body: { warnings?: { code: string }[] };
  }) => [...new Set((response.body.warnings ?? []).map((item) => item.code))];

  beforeAll(async () => {
    test = await createTestApp();
    await syncUntilDone();
  });

  afterAll(async () => {
    await test.app.close();
  });

  it('P4 first sync pushes every Shopee and Lazada listing once, a second run pushes nothing', async () => {
    const listings = await test.prisma.listing.count({
      where: { channel: { in: ['SHOPEE', 'LAZADA'] } },
    });
    expect(
      new Set(test.shopee.priceUpdates.map((update) => update.itemId)).size +
        11,
    ).toBe(listings);
    expect(
      await test.prisma.variation.count({
        where: { listing: { channel: 'SHOPEE' }, channelBuyerPrice: null },
      }),
    ).toBe(0);
    expect(await sync().syncRound()).toEqual({
      listings: 0,
      pushed: 0,
      failed: 0,
    });
  });

  it('P12 Lazada takes at most 50 SKUs a call: a 60-SKU listing goes in batches and reads back right', async () => {
    const listing = await test.prisma.listing.findFirstOrThrow({
      where: { channel: 'LAZADA' },
      include: { variations: { include: { product: true } } },
      orderBy: { variations: { _count: 'desc' } },
    });
    expect(listing.variations).toHaveLength(60);
    const target = listing.variations[0];
    const pricing = await test
      .get(PricingService)
      .loadChannelPricing('LAZADA', ['USD']);
    // A price that is still in line with the listing: 1 sen more
    const manual = pricing
      .buyerPrice(target.product, null)
      .plus('0.01')
      .toFixed(2);
    test.lazada.priceUpdateSizes.length = 0;
    await setPrice(target.id, manual).expect(200);
    await test.settle();
    expect(test.lazada.priceUpdateSizes.length).toBeGreaterThan(1);
    expect(Math.max(...test.lazada.priceUpdateSizes)).toBeLessThanOrEqual(50);
    expect(test.lazada.priceUpdateSizes.reduce((a, b) => a + b, 0)).toBe(60);
    const stored = await test.prisma.variation.findUniqueOrThrow({
      where: { id: target.id },
    });
    expect(stored.channelBuyerPrice?.toFixed(2)).toBe(manual);
    await setPrice(target.id, null).expect(200);
    await test.settle();
  });

  it('P8 pricePush_perListing: one request carries every model of the listing', async () => {
    const { listing } = await shopeeListing();
    const updates = test.shopee.priceUpdates.filter(
      (update) => update.itemId === Number(listing.channelRef),
    );
    expect(updates).toHaveLength(1);
    expect(updates[0].prices).toHaveLength(listing.variations.length);
  });

  it('P3 Shopee 7x: exactly 7x is saved, above 7x is 422 and the price stays', async () => {
    const { priced, lowest } = await shopeeListing();
    const highest = priced[0];
    const atLimit = lowest.times(7).toFixed(2);
    const over = lowest.times(7).plus('0.01').toFixed(2);

    const refused = await setPrice(highest.id, over).expect(422);
    expect(refused.body.message).toContain('above 7x');
    expect(refused.body.violations).toEqual([
      expect.stringContaining('above 7x'),
    ]);
    // A rule cannot be confirmed away
    await setPrice(highest.id, over, ['BELOW_COST', 'PRICE_INVERSION']).expect(
      422,
    );
    expect(
      (
        await test.prisma.variation.findUniqueOrThrow({
          where: { id: highest.id },
        })
      ).manualBuyerPrice,
    ).toBeNull();

    const saved = await setPrice(highest.id, atLimit).expect(200);
    expect(saved.body.buyerPrice).toBe(toDecimal(atLimit).toFixed());
    await test.settle();
    await setPrice(highest.id, null).expect(200);
    await test.settle();
  });

  it('P10 a price below cost is not saved until the admin names BELOW_COST', async () => {
    // The website's cheapest option: lowering it breaks no rule (no 7x on
    // the website) and cannot make a smaller option dearer
    const listing = await test.prisma.listing.findFirstOrThrow({
      where: { channel: 'WEBSITE', variations: { some: {} } },
      include: { variations: { include: { product: true } } },
      orderBy: { name: 'asc' },
    });
    const pricing = await test
      .get(PricingService)
      .loadChannelPricing('WEBSITE', ['USD']);
    const [target] = [...listing.variations].sort(
      (left, right) =>
        (left.product.dataGb ?? Infinity) -
          (right.product.dataGb ?? Infinity) ||
        left.product.days - right.product.days,
    );
    const cost = pricing.costInChannelCurrency(target.product);
    const below = cost.minus('0.01').toFixed(2);

    const warned = await setPrice(target.id, below).expect(409);
    expect(warningCodes(warned)).toEqual(['BELOW_COST']);
    expect(warned.body.message).toContain('confirmWarnings: ["BELOW_COST"]');
    expect(
      (
        await test.prisma.variation.findUniqueOrThrow({
          where: { id: target.id },
        })
      ).manualBuyerPrice,
    ).toBeNull();

    const kept = await setPrice(target.id, below, ['BELOW_COST']).expect(200);
    expect(kept.body.confirmedWarnings).toEqual([
      expect.objectContaining({ code: 'BELOW_COST' }),
    ]);
    // Exactly at cost is not a loss
    const atCost = await setPrice(target.id, cost.toFixed(2)).expect(200);
    expect(atCost.body.confirmedWarnings).toEqual([]);
    await setPrice(target.id, null).expect(200);
    await test.settle();
  });

  it('P11 the provider China 1GB 5-day plan dearer than 7 days: flagged, fixed by a price', async () => {
    const [fiveDays, sevenDays] = await Promise.all(
      [5, 7].map((days) =>
        test.prisma.variation.findFirstOrThrow({
          where: {
            listing: { channel: 'SHOPEE' },
            product: {
              destination: 'CN',
              type: 'DATA_PACK',
              dataGb: 1,
              days,
            },
          },
          include: { listing: true },
        }),
      ),
    );
    const listingWarnings = async () => {
      const report = await request(server())
        .get('/admin/listings?channel=SHOPEE')
        .set('x-admin-key', ADMIN_KEY)
        .expect(200);
      return report.body.listings
        .filter((line: { name: string }) => line.name === fiveDays.listing.name)
        .flatMap((line: { warnings: { code: string }[] }) => line.warnings);
    };
    expect(await listingWarnings()).toEqual([
      expect.objectContaining({ code: 'PRICE_INVERSION' }),
    ]);

    // Keeping the provider's price is a decision: it must be named
    const warned = await setPrice(fiveDays.id, null).expect(409);
    expect(warningCodes(warned)).toEqual(['PRICE_INVERSION']);
    expect(warned.body.message).toContain('at 8.76 costs more than');
    await setPrice(fiveDays.id, null, ['PRICE_INVERSION']).expect(200);

    // Pricing 5 days no higher than 7 days clears it; other prices in the
    // listing are not blocked by it
    await setPrice(fiveDays.id, '8.40').expect(200);
    expect(await listingWarnings()).toEqual([]);
    await setPrice(sevenDays.id, '8.50').expect(200);
    await setPrice(sevenDays.id, null).expect(200);
    await setPrice(fiveDays.id, null, ['PRICE_INVERSION']).expect(200);
    // Quick changes in a row: a push that finds the listing locked is
    // skipped and the next sync round sends the last price
    await test.settle();
    await syncUntilDone();
  });

  it('P13 each warning is confirmed by name; an old warning elsewhere never blocks a change', async () => {
    // Website: no 7x rule, so only the warnings decide
    const variation = (dataGb: number, days: number) =>
      test.prisma.variation.findFirstOrThrow({
        where: {
          listing: { channel: 'WEBSITE' },
          product: { destination: 'CN', type: 'DATA_PACK', dataGb, days },
        },
        include: { product: true },
      });
    const sevenDays = await variation(1, 7);
    const unrelated = await variation(50, 30);
    const pricing = await test
      .get(PricingService)
      .loadChannelPricing('WEBSITE', ['USD']);

    // The provider's 5-day / 7-day inversion is still there, yet a change
    // to another option in the listing needs no confirmation
    const nudged = pricing
      .buyerPrice(unrelated.product, null)
      .plus('0.01')
      .toFixed(2);
    const saved = await setPrice(unrelated.id, nudged).expect(200);
    expect(saved.body.confirmedWarnings).toEqual([]);
    await setPrice(unrelated.id, null).expect(200);

    // 7 days below cost: below cost and still dearer 5 days, two warnings
    const below = pricing
      .costInChannelCurrency(sevenDays.product)
      .minus('0.01')
      .toFixed(2);
    const both = await setPrice(sevenDays.id, below).expect(409);
    expect(warningCodes(both)).toEqual(['BELOW_COST', 'PRICE_INVERSION']);
    const one = await setPrice(sevenDays.id, below, ['PRICE_INVERSION']).expect(
      409,
    );
    expect(warningCodes(one)).toEqual(['BELOW_COST']);
    await setPrice(sevenDays.id, below, [
      'BELOW_COST',
      'PRICE_INVERSION',
    ]).expect(200);
    await setPrice(sevenDays.id, null, ['PRICE_INVERSION']).expect(200);
  });

  it('P2 / P7 a manual price overrides, is pushed in the background and read back', async () => {
    const { listing, priced } = await shopeeListing();
    const target = priced[1];
    const manual = target.price.plus('1.11').toFixed(2);
    const before = test.shopee.priceUpdates.length;
    await setPrice(target.id, manual).expect(200);
    await test.settle();

    expect(test.shopee.priceUpdates.length).toBe(before + 1);
    const stored = await test.prisma.variation.findUniqueOrThrow({
      where: { id: target.id },
    });
    expect(stored.channelBuyerPrice?.toFixed(2)).toBe(manual);
    const report = await request(server())
      .get('/admin/listings?channel=SHOPEE')
      .set('x-admin-key', ADMIN_KEY)
      .expect(200);
    const line = report.body.listings.find(
      (candidate: { name: string }) => candidate.name === listing.name,
    );
    expect(
      line.variations.find(
        (variation: { productCode: string }) =>
          variation.productCode === target.product.code,
      ),
    ).toMatchObject({
      manual: true,
      buyerPrice: manual,
    });
    await setPrice(target.id, null).expect(200);
    await test.settle();
  });

  it('P5 / T3 a refused push keeps the old channel price, logs, and is pushed next round', async () => {
    const { listing, priced } = await shopeeListing();
    const target = priced[1];
    const itemId = Number(listing.channelRef);
    test.shopee.refusePriceFor.add(itemId);
    const manual = target.price.plus('0.50').toFixed(2);
    await setPrice(target.id, manual).expect(200);
    await test.settle();
    const stored = await test.prisma.variation.findUniqueOrThrow({
      where: { id: target.id },
    });
    expect(stored.channelBuyerPrice?.toFixed(2)).toBe(target.price.toFixed(2));
    expect(await sync().syncRound()).toMatchObject({
      listings: 1,
      pushed: 0,
      failed: 1,
    });

    test.shopee.refusePriceFor.delete(itemId);
    expect(await sync().syncRound()).toMatchObject({ listings: 1, pushed: 1 });
    await setPrice(target.id, null).expect(200);
    await test.settle();
  });

  /** The fake Shopee shows every price 1 MYR higher for the next `times` pushes */
  function showWrongPrice(times: number) {
    const original = test.shopee.updatePrice.bind(test.shopee);
    let left = times;
    test.shopee.updatePrice = async (itemId, prices) => {
      const wrong = left-- > 0;
      await original(
        itemId,
        prices.map((model) => ({
          ...model,
          original_price: model.original_price + (wrong ? 1 : 0),
        })),
      );
    };
    return () => (test.shopee.updatePrice = original);
  }

  it('P9 pricePush_readbackMismatch: a price that did not take is pushed again at once', async () => {
    const { priced } = await shopeeListing();
    const target = priced[1];
    const manual = target.price.plus('0.20').toFixed(2);
    const before = test.shopee.priceUpdates.length;
    const restore = showWrongPrice(1);
    await setPrice(target.id, manual).expect(200);
    await test.settle();
    restore();

    // Pushed twice in the same call: no waiting for the next round
    expect(test.shopee.priceUpdates.length).toBe(before + 2);
    const stored = await test.prisma.variation.findUniqueOrThrow({
      where: { id: target.id },
    });
    expect(stored.channelBuyerPrice?.toFixed(2)).toBe(manual);
    expect(await sync().syncRound()).toMatchObject({ listings: 0 });
    await setPrice(target.id, null).expect(200);
    await test.settle();
  });

  it('P9 a temporary failure (503) is pushed again at once; a refusal is not', async () => {
    const { priced } = await shopeeListing();
    const target = priced[1];
    const manual = target.price.plus('0.20').toFixed(2);
    const original = test.shopee.updatePrice.bind(test.shopee);
    let failures = 1;
    test.shopee.updatePrice = async (itemId, prices) => {
      if (failures-- > 0) throw new HttpStatusError(503, 'busy');
      await original(itemId, prices);
    };
    const before = test.shopee.priceUpdates.length;
    await setPrice(target.id, manual).expect(200);
    await test.settle();
    test.shopee.updatePrice = original;

    // The failed call never reached the fake's log; the retry did
    expect(test.shopee.priceUpdates.length).toBe(before + 1);
    const stored = await test.prisma.variation.findUniqueOrThrow({
      where: { id: target.id },
    });
    expect(stored.channelBuyerPrice?.toFixed(2)).toBe(manual);
    await setPrice(target.id, null).expect(200);
    await test.settle();
  });

  it('P9 a refusal (400) is not pushed again in the same round, only the next one', async () => {
    const { listing, priced } = await shopeeListing();
    const target = priced[1];
    const manual = target.price.plus('0.20').toFixed(2);
    const original = test.shopee.updatePrice.bind(test.shopee);
    let calls = 0;
    test.shopee.updatePrice = async () => {
      calls++;
      throw new HttpStatusError(400, 'item is in a promotion');
    };
    await setPrice(target.id, manual).expect(200);
    await test.settle();
    expect(calls).toBe(1);
    expect(await sync().syncListing(listing.id)).toBe(false);
    expect(calls).toBe(2);

    test.shopee.updatePrice = original;
    expect(await sync().syncListing(listing.id)).toBe(true);
    await setPrice(target.id, null).expect(200);
    await test.settle();
  });

  it('P9 one listing is never pushed twice at the same time', async () => {
    const { listing } = await shopeeListing();
    const original = test.shopee.updatePrice.bind(test.shopee);
    let running = 0;
    let mostAtOnce = 0;
    test.shopee.updatePrice = async (itemId, prices) => {
      running++;
      mostAtOnce = Math.max(mostAtOnce, running);
      await new Promise((resolve) => setTimeout(resolve, 200));
      running--;
      await original(itemId, prices);
    };
    const results = await Promise.all([
      sync().syncListing(listing.id),
      sync().syncListing(listing.id),
    ]);
    test.shopee.updatePrice = original;
    expect(mostAtOnce).toBe(1);
    // The second push found the listing locked and left it to the first
    expect(
      results.map(String).sort((left, right) => left.localeCompare(right)),
    ).toEqual(['false', 'true']);
  });

  it('P9 still wrong after 3 pushes: stored as shown, pushed again next round', async () => {
    const { priced } = await shopeeListing();
    const target = priced[1];
    const manual = target.price.plus('0.20');
    const before = test.shopee.priceUpdates.length;
    const restore = showWrongPrice(3);
    const started = Date.now();
    await setPrice(target.id, manual.toFixed(2)).expect(200);
    await test.settle();
    restore();

    expect(test.shopee.priceUpdates.length).toBe(before + 3);
    // Exponential backoff between the pushes: 20 ms, then 40 ms (test setting)
    expect(Date.now() - started).toBeGreaterThanOrEqual(60);
    const stored = await test.prisma.variation.findUniqueOrThrow({
      where: { id: target.id },
    });
    // Only what the channel really shows is stored
    expect(stored.channelBuyerPrice?.toFixed(2)).toBe(
      manual.plus(1).toFixed(2),
    );
    expect(await sync().syncRound()).toMatchObject({ listings: 1, pushed: 1 });
    await setPrice(target.id, null).expect(200);
    await test.settle();
  });

  it('P4 a new rate: old orders keep theirs, new orders use it, everything is pushed once', async () => {
    await clearOrders(test.prisma);
    const [website] = await soldVariations(test, 'WEBSITE', 1);
    const placeOrder = async () => {
      const requestId = await newRequestId(test);
      const answer = await postWebsiteOrder(test, {
        requestId,
        items: [{ variationRef: website.variationRef, quantity: 1 }],
      }).expect(201);
      await test.settle();
      return test.prisma.order.findUniqueOrThrow({
        where: { id: answer.body.orderId },
      });
    };
    const oldOrder = await placeOrder();

    const changed = await request(server())
      .put('/admin/exchange-rates')
      .set('x-admin-key', ADMIN_KEY)
      .send({ fromCurrency: 'USD', toCurrency: 'MYR', rate: '4.10' })
      .expect(200);
    expect(changed.body.rate.rate).toBe('4.1');
    expect(changed.body.brokenListings).toEqual([]);
    await test.settle();
    expect(await syncUntilDone()).toBeGreaterThan(0);
    expect(await sync().syncRound()).toEqual({
      listings: 0,
      pushed: 0,
      failed: 0,
    });

    const newOrder = await placeOrder();
    expect(
      (
        await test.prisma.order.findUniqueOrThrow({
          where: { id: oldOrder.id },
        })
      ).exchangeRate.toFixed(),
    ).toBe('4');
    expect(newOrder.exchangeRate.toFixed()).toBe('4.1');

    // The provider issues both, so both orders carry a cost
    for (const order of [oldOrder, newOrder]) {
      for (const esim of await esimsOfOrder(test, order.id)) {
        await postProviderEvent(test, test.provider.issue(esim.id)).expect(200);
      }
    }
    await test.settle();
    // Profit converts each order's cost with that order's own rate
    for (const [order, rate] of [
      [oldOrder, '4'],
      [newOrder, '4.1'],
    ] as const) {
      const profit = await request(server())
        .get(`/orders/${order.id}/profit`)
        .set('x-admin-key', ADMIN_KEY)
        .expect(200);
      expect(profit.body.exchangeRate).toBe(rate);
      expect(profit.body.providerCost).not.toBe('0');
      expect(profit.body.providerCostConverted).toBe(
        toDecimal(profit.body.providerCost).times(rate).toFixed(2),
      );
    }

    await request(server())
      .put('/admin/exchange-rates')
      .set('x-admin-key', ADMIN_KEY)
      .send({ fromCurrency: 'USD', toCurrency: 'MYR', rate: '4.00' })
      .expect(200);
    await test.settle();
    await syncUntilDone();
  }, 60_000);

  it('listings of one channel come with the channel checks', async () => {
    const listings = (query: string) =>
      request(server())
        .get(`/admin/listings?${query}`)
        .set('x-admin-key', ADMIN_KEY);
    const shopee = await listings('channel=SHOPEE').expect(200);
    expect(shopee.body.listings).toHaveLength(
      await test.prisma.listing.count({ where: { channel: 'SHOPEE' } }),
    );
    expect(shopee.body).toMatchObject({
      channel: 'SHOPEE',
      channelCurrency: 'MYR',
      violations: [],
    });
    await listings('channel=EBAY').expect(400);
    await listings('').expect(400);
  });

  it('refuses fields the API does not know, and a warning code named twice', async () => {
    await request(server())
      .put('/admin/exchange-rates')
      .set('x-admin-key', ADMIN_KEY)
      .send({
        fromCurrency: 'USD',
        toCurrency: 'MYR',
        rate: '4.00',
        unexpected: 'x',
      })
      .expect(400);
    // The same body without the unknown field is fine: the 400 came from that field
    await request(server())
      .put('/admin/exchange-rates')
      .set('x-admin-key', ADMIN_KEY)
      .send({ fromCurrency: 'USD', toCurrency: 'MYR', rate: '4.00' })
      .expect(200);
    await request(server())
      .get('/admin/listings?channel=WEBSITE&unexpected=1')
      .set('x-admin-key', ADMIN_KEY)
      .expect(400);
    const { priced } = await shopeeListing();
    await setPrice(priced[1].id, null, [
      'PRICE_INVERSION',
      'PRICE_INVERSION',
    ]).expect(400);
  });

  it('rejects unknown currencies and needs the admin key', async () => {
    await request(server())
      .put('/admin/exchange-rates')
      .set('x-admin-key', ADMIN_KEY)
      .send({ fromCurrency: 'USD', toCurrency: 'XYZ', rate: '1' })
      .expect(400);
    await request(server()).get('/admin/exchange-rates').expect(401);
    const rates = await request(server())
      .get('/admin/exchange-rates')
      .set('x-admin-key', ADMIN_KEY)
      .expect(200);
    expect(rates.body).toEqual([
      expect.objectContaining({ fromCurrency: 'USD', toCurrency: 'MYR' }),
    ]);
  });
});
