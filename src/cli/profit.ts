import { ProfitService } from '../modules/profit/profit.service.js';
import { renderTable } from './helpers/print-table.js';
import { runCli } from './helpers/run-cli.js';

/** Profit of every order; reads channel settlements first */
await runCli('profit', async (app) => {
  const profits = app.get(ProfitService);
  const payouts = await profits.refreshPayouts();
  const lines = await profits.allOrderProfits();
  process.stdout.write(
    renderTable(
      lines.map((line) => ({
        order: line.orderId,
        channel: line.channel,
        status: line.status,
        currency: line.channelCurrency,
        revenue: `${line.revenue.amount} (${line.revenue.source})`,
        cost: `${line.providerCost} ${line.providerCurrency} x ${line.exchangeRate} = ${line.providerCostConverted}`,
        providerRefund: line.providerRefundConverted,
        profit: line.final ? line.profit : `${line.profit} (pending)`,
      })),
      [
        'order',
        'channel',
        'status',
        'currency',
        'revenue',
        'cost',
        'providerRefund',
        'profit',
      ],
    ),
  );
  return `${lines.length} order(s); ${payouts.settled} newly settled`;
});
