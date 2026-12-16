import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import {
  Prisma,
  type PrismaClient,
} from '../../src/generated/prisma/client.js';
import { CatalogImportService } from '../../src/modules/catalog/catalog-import.service.js';
import { parseCatalogFile } from '../../src/modules/catalog/helpers/catalog-file-parser.js';
import { readCatalogJson } from '../catalog-file.js';
import { createTestPrisma, resetDatabase } from './test-prisma.js';

describe('catalogue import against the database (C1-C8)', () => {
  let prisma: PrismaClient;
  let service: CatalogImportService;
  let close: () => Promise<void>;

  beforeAll(async () => {
    prisma = createTestPrisma();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    await moduleRef.init();
    service = moduleRef.get(CatalogImportService);
    close = () => moduleRef.close();
  });

  afterAll(async () => {
    await close();
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
  });

  it('C1: stores 570 products with the expected split per destination and type', async () => {
    const report = await service.importFile(readCatalogJson());
    expect(report.counts).toMatchObject({ CREATE: 570, REJECT: 0 });

    const groups = await prisma.product.groupBy({
      by: ['destination', 'type'],
      _count: { _all: true },
      orderBy: [{ destination: 'asc' }, { type: 'asc' }],
    });
    expect(
      groups.map(
        (group) => `${group.destination} ${group.type} ${group._count._all}`,
      ),
    ).toEqual([
      'CN DAILY_PACK 60',
      'CN DATA_PACK 42',
      'HK-MO DAILY_PACK 120',
      'HK-MO DATA_PACK 42',
      'SG DAILY_PACK 60',
      'SG DATA_PACK 42',
      'TH DAILY_PACK 60',
      'TH DATA_PACK 42',
      'VN DAILY_PACK 60',
      'VN DATA_PACK 42',
    ]);
  });

  it('C2: 90 products fall in the unlimited tier (60 uncapped + 30 HK-MO 100GB)', async () => {
    await service.importFile(readCatalogJson());
    const uncapped = await prisma.product.count({
      where: { type: 'DAILY_PACK', dataGb: null },
    });
    const hundredGb = await prisma.product.count({
      where: { type: 'DAILY_PACK', dataGb: 100, destination: 'HK-MO' },
    });
    expect([uncapped, hundredGb]).toEqual([60, 30]);
  });

  it('C3: costs add up to exactly 8122.58 USD and read back equal to the JSON', async () => {
    await service.importFile(readCatalogJson());
    const products = await prisma.product.findMany();
    const total = products.reduce(
      (sum, product) => sum.plus(product.providerCost),
      new Prisma.Decimal(0),
    );
    expect(total.toFixed(2)).toBe('8122.58');
    expect(
      new Set(products.map((product) => product.providerCurrency)),
    ).toEqual(new Set(['USD']));

    const records = parseCatalogFile(readCatalogJson()) as {
      productCode: string;
      netPrice: string;
    }[];
    const storedCost = new Map(
      products.map((product) => [product.code, product.providerCost]),
    );
    for (const record of records
      .filter((_, index) => index % 11 === 0)
      .slice(0, 50)) {
      expect(storedCost.get(record.productCode)?.equals(record.netPrice)).toBe(
        true,
      );
    }
  });

  it('C4: a second import keeps 570 products and reports every row as unchanged', async () => {
    await service.importFile(readCatalogJson());
    const idsBefore = await prisma.product.findMany({
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    const report = await service.importFile(readCatalogJson());
    expect(report.counts).toMatchObject({ KEEP: 570, CREATE: 0, UPDATE: 0 });
    const idsAfter = await prisma.product.findMany({
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    expect(idsAfter).toEqual(idsBefore);
  });

  it('C5: warns exactly about 30 HK-MO 100GB rows and 1 CN price inversion', async () => {
    const report = await service.importFile(readCatalogJson());
    const warnings = report.rows.flatMap((row) => row.warnings);
    expect(
      warnings.filter((warning) => warning.includes('unlimited tier')),
    ).toHaveLength(30);
    const inversions = report.rows.filter((row) =>
      row.warnings.some((warning) => warning.startsWith('price inversion')),
    );
    expect(inversions).toHaveLength(1);
    expect(inversions[0].warnings.join()).toContain(
      '5 days costs 1.46, more than 7 days at 1.4',
    );
    expect(report.counts.warnings).toBe(31);
  });

  it('C8: rejects broken rows with reasons and updates only the changed price', async () => {
    await service.importFile(readCatalogJson());
    const records = parseCatalogFile(readCatalogJson()) as Record<
      string,
      unknown
    >[];
    const [missingCode, negativePrice, repriced] = [
      records[0],
      records[1],
      records[3],
    ];
    delete missingCode.productCode;
    negativePrice.netPrice = '-4.14';
    records[4] = { ...records[2] };
    const oldPrice = String(repriced.netPrice);
    repriced.netPrice = '9.99';

    const before = await prisma.product.findMany({ orderBy: { code: 'asc' } });
    const report = await service.importRecords(records);

    expect(report.rows[0]).toMatchObject({
      outcome: 'REJECT',
      reasons: ['productCode is missing'],
    });
    expect(report.rows[1].outcome).toBe('REJECT');
    expect(report.rows[1].reasons.join()).toContain(
      'netPrice must be a positive decimal',
    );
    expect(report.rows[4]).toMatchObject({
      outcome: 'REJECT',
      reasons: ['duplicate productCode, first seen in row 3'],
    });
    expect(report.rows[3]).toMatchObject({
      outcome: 'UPDATE',
      changes: [{ field: 'providerCost', before: oldPrice, after: '9.99' }],
    });
    expect(report.counts).toMatchObject({ REJECT: 3, UPDATE: 1 });

    const after = await prisma.product.findMany({ orderBy: { code: 'asc' } });
    const changed = after.filter(
      (product, index) =>
        !product.providerCost.equals(before[index].providerCost),
    );
    expect(changed.map((product) => product.code)).toEqual([
      repriced.productCode,
    ]);
  });

  it('reports an unreadable file as a 400 error', async () => {
    await expect(service.importFile('{not json')).rejects.toThrow(
      /Cannot read the JSON file/,
    );
  });
});
