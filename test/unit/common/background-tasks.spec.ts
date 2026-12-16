import type { AppLogger } from '../../../src/common/logger/app-logger.service.js';
import {
  currentContext,
  runWithContext,
} from '../../../src/common/context/request-context.js';
import { BackgroundTasks } from '../../../src/common/background/background-tasks.js';

describe('BackgroundTasks', () => {
  it('runs after the caller returns, keeps the log context and logs errors', async () => {
    const error = vi.fn();
    const tasks = new BackgroundTasks({
      pino: { error },
    } as unknown as AppLogger);
    const order: string[] = [];
    let seenRequestId: string | undefined;

    runWithContext({ requestId: 'r-1' }, () => {
      tasks.run('DELIVER', async () => {
        seenRequestId = currentContext()?.requestId;
        order.push('background');
      });
      tasks.run('DELIVER', async () => {
        throw new Error('boom');
      });
      order.push('reply');
    });
    await tasks.drain();

    expect(order).toEqual(['reply', 'background']);
    expect(seenRequestId).toBe('r-1');
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ stage: 'DELIVER' }),
      'DELIVER failed in the background',
    );
  });
});
