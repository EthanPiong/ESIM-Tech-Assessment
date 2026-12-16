import { EsimSyncService } from '../modules/esim/esim-sync.service.js';
import { runCli } from './helpers/run-cli.js';

/** One round of the eSIM sync job */
await runCli('sweep', async (app) => {
  const report = await app.get(EsimSyncService).sweep();
  if (report.failed > 0) process.exitCode = 1;
  return (
    `${report.checked} eSIM(s) checked, ${report.succeeded} moved on, ${report.failed} failed, ` +
    `${report.timedOut} timed out${report.paused ? '; purchases paused (low balance)' : ''}`
  );
});
