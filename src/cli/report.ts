import { z } from 'zod';
import { reportQuerySchema } from '../modules/profit/dto/report-query.dto.js';
import { ProfitService } from '../modules/profit/profit.service.js';
import { renderTable } from './helpers/print-table.js';
import { runCli } from './helpers/run-cli.js';

/** `npm run report -- --from 2026-12-01 --to 2026-12-31` (at most 92 days) */
const argument = (name: string) => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
};
// Same check as the API, before the app starts; a bad date prints only the reason
const parsed = reportQuerySchema.safeParse({
  from: argument('--from'),
  to: argument('--to'),
});
if (!parsed.success) {
  process.stderr.write(`report: ${z.prettifyError(parsed.error)}\n`);
  process.exit(1);
}
const { from, to } = parsed.data;

await runCli('report', async (app) => {
  // Shop days in REPORT_TIME_ZONE, like the API
  const rows = await app.get(ProfitService).report(from, to);
  process.stdout.write(
    renderTable(rows as unknown as Record<string, unknown>[], [
      'day',
      'channel',
      'destination',
      'currency',
      'orders',
      'esimsSold',
      'esimsRefunded',
      'refundRate',
      'revenue',
      'profit',
      'pendingOrders',
    ]),
  );
  return `${rows.length} row(s)`;
});
