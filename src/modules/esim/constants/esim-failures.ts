/**
 * Failure codes and what we do with them. Codes are the
 * provider's (provider-api 1, 5.1, 7.2) plus our own TIMEOUT and DELIVERY.
 */

/** Worth a new key and another try after ESIM_RETRY_INTERVAL_MINUTES */
export const RETRYABLE_FAILURES = ['5044', '2000', '0429'];

/** Balance too low: pauses every purchase until the balance is back */
export const LOW_BALANCE_FAILURE = '4010';

/** Waited longer than ESIM_MAX_WAIT_HOURS since the order: a person takes over */
export const TIMEOUT_FAILURE = 'TIMEOUT';
