/** Protocol values from provider-api.md; not configuration. */
export const PROVIDER_SUCCESS_CODE = '0000';

/** Reply the provider expects, exactly (provider-api 7.1) */
export const PROVIDER_WEBHOOK_ACK = { code: '0000', msg: 'success' } as const;

/** Public codes worth an immediate retry with the same key (provider-api 1) */
export const PROVIDER_RETRYABLE_CODES = new Set(['2000', '0429']);

/** Token invalid or unknown: fetch a new token once and try again */
export const PROVIDER_TOKEN_CODES = new Set(['2003', '2004']);

/** code 5000 with this subCode: an order with this idempotency key is still processing */
export const PROVIDER_IN_PROGRESS_SUB_CODE = '5000';

/** subCode 4010: balance too low */
export const PROVIDER_LOW_BALANCE_CODE = '4010';

/**
 * Requests per second per endpoint (provider-api). order/create lists no
 * QPS; we assume 10 to stay well below the others.
 */
export const PROVIDER_QPS = {
  token: 5,
  create: 10,
  findOrders: 50,
  balance: 50,
} as const;

/** Refresh a cached token this long before it expires */
export const TOKEN_REFRESH_MARGIN_SECONDS = 300;
