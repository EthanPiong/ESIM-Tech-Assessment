import type { EsimStatus } from '../../../src/generated/prisma/client.js';
import { summarizeOrder } from '../../../src/modules/esim/helpers/order-status.js';

/** FAILURE here is a refusal that is never retried (5013) */
const withPermanentFailures = (statuses: readonly EsimStatus[]) =>
  statuses.map((status) => ({
    status,
    failureReason: status === 'FAILURE' ? '5013' : null,
  }));

describe('summarizeOrder', () => {
  it.each([
    [['COMPLETE', 'COMPLETE'], 'COMPLETE', null],
    [['COMPLETE', 'FAILURE', 'COMPLETE'], 'PARTIAL', '1 of 3 eSIMs failed'],
    [['FAILURE', 'FAILURE'], 'FAILURE', '2 of 2 eSIMs failed'],
    [['VOID', 'VOID'], 'VOID', null],
    [['COMPLETE', 'VOID'], 'COMPLETE', null],
    [['BUYING', 'COMPLETE'], 'PROCESSING', null],
    [['PENDING', 'FAILURE'], 'PROCESSING', '1 of 2 eSIMs failed'],
  ] as const)('%j -> %s', (statuses, status, failureReason) => {
    expect(summarizeOrder(withPermanentFailures(statuses))).toMatchObject({
      status,
      failureReason,
    });
  });

  it.each(['5044', '2000', '0429', '4010'])(
    'a failure that is still retried (%s) keeps the order PROCESSING, not final',
    (code) => {
      expect(
        summarizeOrder([
          { status: 'COMPLETE', failureReason: null },
          { status: 'FAILURE', failureReason: code },
        ]),
      ).toEqual({
        status: 'PROCESSING',
        failureReason: '1 of 2 eSIMs failed',
        final: false,
      });
    },
  );

  it('once the retries end in TIMEOUT the order is final', () => {
    expect(
      summarizeOrder([
        { status: 'COMPLETE', failureReason: null },
        { status: 'FAILURE', failureReason: 'TIMEOUT' },
      ]),
    ).toEqual({
      status: 'PARTIAL',
      failureReason: '1 of 2 eSIMs failed',
      final: true,
    });
  });
});
