import {
  addToContext,
  currentContext,
  runWithContext,
} from '../../../src/common/context/request-context.js';

describe('request context', () => {
  it('is empty outside a run', () => {
    expect(currentContext()).toBeUndefined();
  });

  it('keeps ids through awaits and adds new ones', async () => {
    await runWithContext({ requestId: 'r-1' }, async () => {
      await Promise.resolve();
      addToContext({ orderId: 'o-1' });
      await new Promise((resolve) => setTimeout(resolve, 1));
      expect(currentContext()).toEqual({ requestId: 'r-1', orderId: 'o-1' });
    });
  });

  it('nested runs copy the outer ids without changing them', () => {
    runWithContext({ requestId: 'r-2', orderId: 'o-2' }, () => {
      runWithContext({ esimId: 'e-1' }, () => {
        expect(currentContext()).toEqual({
          requestId: 'r-2',
          orderId: 'o-2',
          esimId: 'e-1',
        });
      });
      expect(currentContext()).toEqual({ requestId: 'r-2', orderId: 'o-2' });
    });
  });

  it('generates a requestId when none is given', () => {
    runWithContext({}, () => {
      expect(currentContext()?.requestId).toMatch(/^[0-9a-f-]{36}$/);
    });
  });
});
