import { Test } from '@nestjs/testing';
import { NodeAdapter, type NestNodeApplication } from '@nestjs/platform-node';
import { AppModule } from '../../src/app.module.js';
import { BackgroundTasks } from '../../src/common/background/background-tasks.js';
import { PINO } from '../../src/common/logger/app-logger.service.js';
import { createLogger } from '../../src/common/logger/create-logger.js';
import { LazadaApiClient } from '../../src/integrations/lazada/lazada-api.client.js';
import { PROVIDER_CLIENT } from '../../src/integrations/provider/provider-client.interface.js';
import { ShopeeApiClient } from '../../src/integrations/shopee/shopee-api.client.js';
import { CatalogImportService } from '../../src/modules/catalog/catalog-import.service.js';
import { ListingService } from '../../src/modules/catalog/listing.service.js';
import { ExchangeRateService } from '../../src/modules/pricing/exchange-rate.service.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { ConfigService } from '@nestjs/config';
import { readCatalogJson } from '../catalog-file.js';
import { resetDatabase } from '../db/test-prisma.js';
import { FakeLazadaApi, FakeShopeeApi } from './fake-channels.js';
import { FakeProvider } from './fake-provider.js';

export interface TestApp {
  app: NestNodeApplication;
  prisma: PrismaService;
  provider: FakeProvider;
  shopee: FakeShopeeApi;
  lazada: FakeLazadaApi;
  /** Every line the app logged, as written (only with captureLogs) */
  logLines: string[];
  /** Waits for work started after a reply (buying, delivery) */
  settle(): Promise<void>;
  get<T>(token: new (...args: never[]) => T): T;
}

/**
 * The whole app over HTTP with the provider and both platforms faked in
 * memory, on the test database. `seed` loads the brief's catalogue and the
 * listings once, so orders have variations to point at.
 */
export async function createTestApp(
  options: { seed?: boolean; captureLogs?: boolean } = {},
): Promise<TestApp> {
  const logLines: string[] = [];
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PROVIDER_CLIENT)
    .useFactory({
      factory: (config: ConfigService) => new FakeProvider(config as never),
      inject: [ConfigService],
    })
    .overrideProvider(ShopeeApiClient)
    .useFactory({
      factory: (config: ConfigService) => new FakeShopeeApi(config as never),
      inject: [ConfigService],
    })
    .overrideProvider(LazadaApiClient)
    .useFactory({
      factory: (config: ConfigService) => new FakeLazadaApi(config as never),
      inject: [ConfigService],
    })
    .overrideProvider(PINO)
    .useFactory({
      factory: () =>
        createLogger(
          {
            NODE_ENV: 'test',
            LOG_LEVEL: 'warn',
            LOG_DIR: 'logs',
            LOG_RETENTION_DAYS: 14,
          },
          options.captureLogs
            ? { write: (line: string) => void logLines.push(line) }
            : undefined,
        ),
    })
    .compile();
  const app = moduleRef.createNestApplication<NestNodeApplication>(
    new NodeAdapter(),
    { rawBody: true },
  );
  await app.init();

  const prisma = app.get(PrismaService);
  if (options.seed !== false) {
    await resetDatabase(prisma);
    await app.get(ExchangeRateService).seedBriefRate();
    await app.get(CatalogImportService).importFile(readCatalogJson());
    await app.get(ListingService).generateAll();
  }
  const background = app.get(BackgroundTasks);
  return {
    app,
    prisma,
    provider: app.get(PROVIDER_CLIENT),
    shopee: app.get(ShopeeApiClient),
    lazada: app.get(LazadaApiClient),
    logLines,
    settle: () => background.drain(),
    get: (token) => app.get(token),
  };
}

/** Removes orders and refunds but keeps the catalogue, between tests */
export async function clearOrders(prisma: PrismaService): Promise<void> {
  await prisma.$executeRawUnsafe(
    'TRUNCATE refund_item, refund, esim, order_item, "order"',
  );
}
