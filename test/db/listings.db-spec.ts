import { createHash } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { CatalogImportService } from '../../src/modules/catalog/catalog-import.service.js';
import { CHANNEL_LISTING_RULES } from '../../src/modules/channels/constants/channel-rules.js';
import {
  findListingViolations,
  priceRange,
} from '../../src/modules/catalog/grouping/listing-checker.js';
import {
  countProblems,
  renderListingMarkdown,
} from '../../src/modules/catalog/helpers/listing-markdown.js';
import {
  CHANNELS,
  ListingService,
} from '../../src/modules/catalog/listing.service.js';
import { ExchangeRateService } from '../../src/modules/pricing/exchange-rate.service.js';
import { PricingService } from '../../src/modules/pricing/pricing.service.js';
import { readCatalogJson } from '../catalog-file.js';
import { createTestPrisma, resetDatabase } from './test-prisma.js';

describe('listings against the database (L1-L11)', () => {
  let prisma: PrismaClient;
  let listings: ListingService;
  let pricing: PricingService;
  let close: () => Promise<void>;

  const reportAll = async () => {
    const reports = [];
    for (const channel of CHANNELS)
      reports.push(await listings.report(channel));
    return reports;
  };

  beforeAll(async () => {
    prisma = createTestPrisma();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    await moduleRef.init();
    listings = moduleRef.get(ListingService);
    pricing = moduleRef.get(PricingService);
    await resetDatabase(prisma);
    await moduleRef.get(ExchangeRateService).seedBriefRate();
    await moduleRef.get(CatalogImportService).importFile(readCatalogJson());
    await listings.generateAll();
    close = () => moduleRef.close();
  });

  afterAll(async () => {
    await close();
    await prisma.$disconnect();
  });

  it('L8: stores Shopee 34, Lazada 11 and website 10 listings', async () => {
    const counts = await prisma.listing.groupBy({
      by: ['channel'],
      _count: { _all: true },
    });
    expect(
      Object.fromEntries(counts.map((row) => [row.channel, row._count._all])),
    ).toEqual({
      SHOPEE: 34,
      LAZADA: 11,
      WEBSITE: 10,
    });
    expect(await prisma.variation.count()).toBe(570 * 3);
  });

  it('L1, L2, L3: the validator reads the database and finds no problems', async () => {
    const reports = await reportAll();
    expect(countProblems(reports)).toBe(0);
    for (const report of reports) {
      const listed = report.listings.reduce(
        (sum, listing) => sum + listing.variations.length,
        0,
      );
      expect(listed + report.discarded.length).toBe(570);
    }
    expect(
      reports.find((report) => report.channel === 'WEBSITE')?.discarded,
    ).toEqual([]);
  });

  it('L4: the README China example on Shopee is reproduced exactly', async () => {
    const products = await prisma.product.findMany({
      where: { destination: 'CN' },
    });
    const shopeePricing = await pricing.loadChannelPricing('SHOPEE', ['USD']);
    const build = (
      filter: (product: (typeof products)[number]) => boolean,
    ) => ({
      name: 'example',
      variations: products.filter(filter).map((product) => ({
        productId: product.id,
        productCode: product.code,
        destination: product.destination,
        type: product.type,
        dataGb: product.dataGb,
        days: product.days,
        buyerPrice: shopeePricing.buyerPrice(product),
      })),
    });
    const examples = [
      {
        listing: build(
          (product) =>
            product.type === 'DAILY_PACK' &&
            [1, 2, 3].includes(product.dataGb ?? 0) &&
            product.days >= 4 &&
            product.days <= 12,
        ),
        expected: [24, '17.28', '113.88', '6.6'],
      },
      {
        listing: build(
          (product) =>
            product.type === 'DAILY_PACK' &&
            product.dataGb === null &&
            product.days >= 3 &&
            product.days <= 20,
        ),
        expected: [11, '54.84', '351.00', '6.4'],
      },
      {
        listing: build(
          (product) =>
            product.type === 'DATA_PACK' && (product.dataGb ?? 0) <= 5,
        ),
        expected: [18, '7.32', '31.44', '4.3'],
      },
      {
        listing: build(
          (product) =>
            product.type === 'DATA_PACK' && (product.dataGb ?? 0) >= 10,
        ),
        expected: [24, '43.92', '230.40', '5.2'],
      },
    ];
    for (const { listing, expected } of examples) {
      const { lowest, highest } = priceRange(listing.variations);
      expect([
        listing.variations.length,
        lowest.toFixed(2),
        highest.toFixed(2),
        highest.div(lowest).toFixed(1),
      ]).toEqual(expected);
      expect(
        findListingViolations(listing, CHANNEL_LISTING_RULES.SHOPEE),
      ).toEqual([]);
    }
  });

  it('L7: regrouping keeps every listing and variation id, and the file stays identical', async () => {
    const idsBefore = await prisma.variation.findMany({
      select: { id: true, listingId: true },
      orderBy: { id: 'asc' },
    });
    const hashBefore = createHash('sha256')
      .update(renderListingMarkdown(await reportAll()))
      .digest('hex');
    await listings.generateAll();
    const idsAfter = await prisma.variation.findMany({
      select: { id: true, listingId: true },
      orderBy: { id: 'asc' },
    });
    const hashAfter = createHash('sha256')
      .update(renderListingMarkdown(await reportAll()))
      .digest('hex');
    expect(idsAfter).toEqual(idsBefore);
    expect(hashAfter).toBe(hashBefore);
  });

  it('L10: the output has variation detail: data, days, product code and price', async () => {
    const markdown = renderListingMarkdown(await reportAll());
    expect(markdown).toContain('| Data | Days | Product code | Price (MYR) |');
    expect(markdown).toMatch(/\| 1GB\/Day \| 4 Days \| \S+ \| 17\.28 \|/);
  });

  it('L1, L6: a manual Shopee price above 7x is reported; the same price on Lazada is fine', async () => {
    const cheapest = await prisma.product.findFirstOrThrow({
      where: { destination: 'CN', type: 'DATA_PACK', dataGb: 1, days: 3 },
    });
    const manualPrice = '999.00';
    await prisma.variation.updateMany({
      where: {
        productId: cheapest.id,
        listing: { channel: { in: ['SHOPEE', 'LAZADA'] } },
      },
      data: { manualBuyerPrice: manualPrice },
    });
    try {
      const shopee = await listings.report('SHOPEE');
      const lazada = await listings.report('LAZADA');
      const broken = shopee.listings.filter(
        (listing) => listing.violations.length > 0,
      );
      expect(broken.map((listing) => listing.name)).toEqual([
        'China Data Plan 1–5GB, 3–30 Days',
      ]);
      expect(broken[0].violations[0]).toMatch(/price ratio .* is above 7x/);
      expect(countProblems([lazada])).toBe(0);
      expect(renderListingMarkdown([shopee])).toContain('999.00*');
    } finally {
      await prisma.variation.updateMany({
        where: { productId: cheapest.id },
        data: { manualBuyerPrice: null },
      });
    }
  });

  it('L11: the check flags only the provider China 1GB plan, 5 days dearer than 7, on every channel', async () => {
    for (const report of await reportAll()) {
      const warnings = report.listings.flatMap((listing) => listing.warnings);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatchObject({ code: 'PRICE_INVERSION' });
      expect(warnings[0].message).toMatch(
        /^1GB 5 Days \(\S+\) at 8\.76 costs more than 1GB 7 Days \(\S+\) at 8\.40$/,
      );
    }
    const markdown = renderListingMarkdown(await reportAll());
    expect(
      markdown.match(/- \*\*Check \(PRICE_INVERSION\):\*\*/g),
    ).toHaveLength(3);
    // A warning is not a rule violation: npm run listings still passes
    expect(countProblems(await reportAll())).toBe(0);
  });

  it('reports a product that is neither listed nor discarded', async () => {
    const variation = await prisma.variation.findFirstOrThrow({
      where: { listing: { channel: 'LAZADA' } },
    });
    await prisma.variation.delete({ where: { id: variation.id } });
    try {
      const report = await listings.report('LAZADA');
      expect(report.violations).toEqual([
        expect.stringContaining('is neither listed nor discarded'),
      ]);
      expect(
        report.listings.some((listing) => listing.violations.length > 0),
      ).toBe(true);
    } finally {
      await listings.generate('LAZADA');
    }
    expect(countProblems([await listings.report('LAZADA')])).toBe(0);
  });
});
