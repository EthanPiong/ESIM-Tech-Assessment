import { ChannelPollService } from '../modules/channel-events/channel-poll.service.js';
import { runCli } from './helpers/run-cli.js';

/** One round of the missed-order poll */
await runCli('poll', async (app) => {
  const reports = await app.get(ChannelPollService).pollAll();
  if (reports.some((report) => report.failed > 0)) process.exitCode = 1;
  return reports
    .map(
      (report) =>
        `${report.channel} ${report.events} event(s), ${report.failed} failed`,
    )
    .join('; ');
});
