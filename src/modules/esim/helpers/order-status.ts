import type {
  EsimStatus,
  OrderStatus,
} from '../../../generated/prisma/client.js';
import {
  LOW_BALANCE_FAILURE,
  RETRYABLE_FAILURES,
} from '../constants/esim-failures.js';

/** Order statuses after which the order is shipped on its channel (Shopee ship_order) */
export const SHIPPABLE_STATUSES: readonly OrderStatus[] = [
  'COMPLETE',
  'PARTIAL',
];

/** Failures the sync job still retries: the eSIM is on its way, not lost */
const RETRIED_FAILURES = new Set([...RETRYABLE_FAILURES, LOW_BALANCE_FAILURE]);

/**
 * The order's status, summed up from its eSIMs (doc/02 Order.status):
 * every eSIM delivered or refunded -> COMPLETE; some delivered and some
 * failed -> PARTIAL; all failed -> FAILURE; all refunded -> VOID; anything
 * still on its way -> PROCESSING. A failure that is still retried (5044,
 * 4010, ...) is on its way: the order is not final until the retry or TIMEOUT.
 */
export function summarizeOrder(
  esims: { status: EsimStatus; failureReason: string | null }[],
): {
  status: OrderStatus;
  failureReason: string | null;
  final: boolean;
} {
  const count = (status: EsimStatus) =>
    esims.filter((esim) => esim.status === status).length;
  const total = esims.length;
  const complete = count('COMPLETE');
  const failed = count('FAILURE');
  const voided = count('VOID');
  const retried = esims.filter(
    (esim) =>
      esim.status === 'FAILURE' &&
      RETRIED_FAILURES.has(esim.failureReason ?? ''),
  ).length;
  const failureReason =
    failed > 0 ? `${failed} of ${total} eSIMs failed` : null;

  if (total === 0)
    return { status: 'PENDING', failureReason: null, final: false };
  if (complete + failed + voided < total || retried > 0) {
    return { status: 'PROCESSING', failureReason, final: false };
  }
  if (voided === total)
    return { status: 'VOID', failureReason: null, final: true };
  if (failed === 0)
    return { status: 'COMPLETE', failureReason: null, final: true };
  if (complete === 0 && failed + voided === total)
    return { status: 'FAILURE', failureReason, final: true };
  return { status: 'PARTIAL', failureReason, final: true };
}
