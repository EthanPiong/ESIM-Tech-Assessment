import { backoffDelay } from '../../../src/common/async/backoff.js';

describe('backoffDelay', () => {
  it('doubles the wait before each next retry', () => {
    expect([1, 2, 3, 4].map((retry) => backoffDelay(retry, 1_000))).toEqual([
      1_000, 2_000, 4_000, 8_000,
    ]);
  });
});
