import { writeFile } from 'node:fs/promises';
import {
  countProblems,
  renderListingMarkdown,
} from '../modules/catalog/helpers/listing-markdown.js';
import {
  CHANNELS,
  ListingService,
} from '../modules/catalog/listing.service.js';
import { runCli } from './helpers/run-cli.js';

/** Printed and written next to the README. */
const OUTPUT_PATH = new URL('../../LISTINGS.md', import.meta.url);

await runCli('listings', async (app) => {
  const service = app.get(ListingService);
  const reports = [];
  for (const channel of CHANNELS) reports.push(await service.report(channel));

  const markdown = renderListingMarkdown(reports);
  await writeFile(OUTPUT_PATH, markdown);
  process.stdout.write(markdown);

  const problems = countProblems(reports);
  if (problems > 0) process.exitCode = 1;
  return problems > 0
    ? `${problems} problem(s) found, see "Problem" lines above`
    : 'every listing meets its channel rules; written to LISTINGS.md';
});
