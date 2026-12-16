import { readFile } from 'node:fs/promises';
import { CatalogImportService } from '../modules/catalog/catalog-import.service.js';
import { ListingService } from '../modules/catalog/listing.service.js';
import { ExchangeRateService } from '../modules/pricing/exchange-rate.service.js';
import { runCli } from './helpers/run-cli.js';

/** The catalogue the brief asks us to sell (provider-api 4.1). */
const CATALOG_PATH = new URL(
  '../../question/provider-products.json',
  import.meta.url,
);

await runCli('seed', async (app) => {
  const rate = await app.get(ExchangeRateService).seedBriefRate();
  const content = await readFile(CATALOG_PATH, 'utf8');
  const report = await app.get(CatalogImportService).importFile(content);

  const lines = [
    `exchange rate 1 ${rate.fromCurrency} = ${rate.rate.toFixed(2)} ${rate.toCurrency}`,
    `catalogue: ${report.counts.CREATE} created, ${report.counts.UPDATE} updated, ` +
      `${report.counts.KEEP} unchanged, ${report.counts.REJECT} rejected`,
  ];
  for (const row of report.rows) {
    for (const reason of row.reasons)
      lines.push(`  rejected row ${row.row}: ${reason}`);
    for (const warning of row.warnings)
      lines.push(`  warning ${row.productCode}: ${warning}`);
  }
  for (const result of await app.get(ListingService).generateAll()) {
    lines.push(
      `listings ${result.channel}: ${result.listings} listings, ${result.discarded} products discarded` +
        (result.failed.length > 0
          ? `, ${result.failed.length} failed to save (see logs)`
          : ''),
    );
    if (result.failed.length > 0) process.exitCode = 1;
  }
  if (report.counts.REJECT > 0) process.exitCode = 1;
  return lines.join('\n');
});
