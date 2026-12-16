import {
  endOfDay,
  startOfDay,
} from '../../../src/modules/profit/helpers/report-days.js';

describe('report days in the shop time zone', () => {
  it('a Kuala Lumpur day starts 8 hours before UTC midnight', () => {
    expect(startOfDay('2026-12-01', 'Asia/Kuala_Lumpur').toISOString()).toBe(
      '2026-11-30T16:00:00.000Z',
    );
    expect(endOfDay('2026-12-31', 'Asia/Kuala_Lumpur').toISOString()).toBe(
      '2026-12-31T16:00:00.000Z',
    );
  });

  it('follows daylight saving: London is UTC+1 in July, UTC+0 in January', () => {
    expect(startOfDay('2026-07-01', 'Europe/London').toISOString()).toBe(
      '2026-06-30T23:00:00.000Z',
    );
    expect(startOfDay('2026-01-01', 'Europe/London').toISOString()).toBe(
      '2026-01-01T00:00:00.000Z',
    );
  });

  it('UTC days are plain UTC midnights', () => {
    expect(startOfDay('2026-03-01', 'UTC').toISOString()).toBe(
      '2026-03-01T00:00:00.000Z',
    );
  });
});
