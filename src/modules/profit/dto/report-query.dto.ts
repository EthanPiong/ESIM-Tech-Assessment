import { z } from 'zod';

const day = z.iso.date();

// Any calendar quarter fits; one request stays bounded in time
const MAX_REPORT_DAYS = 92;
const DAY_MS = 86_400_000;

/** GET /reports/profit?from=2026-12-01&to=2026-12-31 (to is inclusive) */
export const reportQuerySchema = z
  .strictObject({ from: day, to: day })
  .refine(({ from, to }) => from <= to, {
    message: 'from must not be after to',
    path: ['to'],
  })
  .refine(
    ({ from, to }) =>
      (Date.parse(to) - Date.parse(from)) / DAY_MS + 1 <= MAX_REPORT_DAYS,
    { message: `at most ${MAX_REPORT_DAYS} days`, path: ['to'] },
  );
export type ReportQueryDto = z.output<typeof reportQuerySchema>;
