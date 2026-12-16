import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { ExchangeRateService } from '../../src/modules/pricing/exchange-rate.service.js';
import { createTestPrisma, resetDatabase } from './test-prisma.js';

describe('ExchangeRateService against the database', () => {
  let prisma: PrismaClient;
  let service: ExchangeRateService;
  let close: () => Promise<void>;

  beforeAll(async () => {
    prisma = createTestPrisma();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    await moduleRef.init();
    service = moduleRef.get(ExchangeRateService);
    close = () => moduleRef.close();
  });

  afterAll(async () => {
    await close();
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
  });

  it('seeds 1 USD = 4.00 MYR and stays at one row when run twice', async () => {
    await service.seedBriefRate();
    await service.seedBriefRate();
    const rows = await prisma.exchangeRate.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ fromCurrency: 'USD', toCurrency: 'MYR' });
    expect(rows[0].rate.toFixed(8)).toBe('4.00000000');
  });

  it('updates the rate of an existing pair', async () => {
    await service.seedBriefRate();
    await service.set('USD', 'MYR', '4.25');
    const row = await prisma.exchangeRate.findFirstOrThrow();
    expect(row.rate.toFixed(2)).toBe('4.25');
  });

  it('refuses a rate between the same currency', async () => {
    expect(() => service.set('MYR', 'MYR', '1')).toThrow(/always 1/);
  });
});
