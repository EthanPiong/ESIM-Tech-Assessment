import { PriceSyncService } from '../modules/pricing/price-sync.service.js';
import { runCli } from './helpers/run-cli.js';

/** One round of the price sync job */
await runCli('push-prices', async (app) => {
  const report = await app.get(PriceSyncService).syncRound();
  if (report.failed > 0) process.exitCode = 1;
  return `${report.listings} listing(s) out of date, ${report.pushed} pushed and read back, ${report.failed} not yet`;
});
