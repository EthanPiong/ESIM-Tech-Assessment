import { RateLimiter } from '../../../src/common/http/rate-limiter.js';

describe('RateLimiter', () => {
  it('spaces calls evenly across a second', async () => {
    let clock = 0;
    const waits: number[] = [];
    const limiter = new RateLimiter(
      4,
      () => clock,
      async (milliseconds) => {
        waits.push(milliseconds);
        clock += milliseconds;
      },
    );
    for (let call = 0; call < 5; call++) await limiter.wait();
    expect(waits).toEqual([250, 250, 250, 250]);
    expect(clock).toBe(1000);
  });

  it('does not wait when calls are already far apart', async () => {
    let clock = 0;
    const sleep = vi.fn(async () => {});
    const limiter = new RateLimiter(10, () => clock, sleep);
    await limiter.wait();
    clock += 500;
    await limiter.wait();
    expect(sleep).not.toHaveBeenCalled();
  });
});
