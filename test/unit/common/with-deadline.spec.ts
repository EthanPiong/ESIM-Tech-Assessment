import {
  DeadlineError,
  withDeadline,
} from '../../../src/common/async/with-deadline.js';

describe('withDeadline', () => {
  it('gives the result when the work finishes in time', async () => {
    await expect(withDeadline(Promise.resolve('stored'), 50)).resolves.toBe(
      'stored',
    );
  });

  it('rejects with DeadlineError when the work is too slow', async () => {
    const slow = new Promise((resolve) => setTimeout(resolve, 200));
    await expect(withDeadline(slow, 10)).rejects.toBeInstanceOf(DeadlineError);
  });
});
