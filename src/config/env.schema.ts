import { z } from 'zod';

const currencyCode = z
  .string()
  .regex(/^[A-Z]{3}$/, 'must be a 3-letter ISO 4217 code');

// Kept as a string so it can be turned into a Decimal without float error
const positiveDecimal = z
  .string()
  .regex(/^\d+(\.\d+)?$/, 'must be a decimal number such as 1.5')
  .refine((value) => Number(value) > 0, 'must be greater than 0');

const secret = (minimum: number) =>
  z.string().min(minimum, `must be at least ${minimum} characters`);

const positiveInteger = (fallback: number) =>
  z.coerce.number().int().min(1).default(fallback);

const flag = (fallback: boolean) =>
  z
    .enum(['true', 'false'])
    .default(fallback ? 'true' : 'false')
    .transform((value) => value === 'true');

const timeZone = z.string().refine((zone) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}, 'must be an IANA time zone such as Asia/Kuala_Lumpur');

/**
 * Every environment variable the app reads. Business code gets these through
 * the injected ConfigService, never from process.env.
 */
export const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),

  DATABASE_URL: z.url(),
  DATABASE_URL_TEST: z.url().optional(),

  // Currency each side settles in
  PROVIDER_CURRENCY: currencyCode.default('USD'),
  CHANNEL_CURRENCY_WEBSITE: currencyCode.default('MYR'),
  CHANNEL_CURRENCY_SHOPEE: currencyCode.default('MYR'),
  CHANNEL_CURRENCY_LAZADA: currencyCode.default('MYR'),

  // Sale price = provider cost x exchange rate x markup (brief: 1.5)
  PRICE_MARKUP: positiveDecimal.default('1.5'),

  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace'])
    .default('warn'),
  LOG_DIR: z.string().min(1).default('logs'),
  LOG_RETENTION_DAYS: z.coerce.number().int().min(1).default(14),

  REPORT_TIME_ZONE: timeZone.default('Asia/Kuala_Lumpur'),

  ADMIN_API_KEY: secret(16),
  REQUEST_ID_SECRET: secret(32),

  // eSIM provider (provider-api.md). Values are fake: no live sandbox exists
  PROVIDER_BASE_URL: z.url().default('https://provider.example.com/openapi'),
  PROVIDER_ACCOUNT_ID: z.string().min(1),
  PROVIDER_SECRET: secret(8),
  PROVIDER_TIMEOUT_MS: positiveInteger(10_000),
  // Immediate retries with the same key on timeout, 2000 or 0429
  PROVIDER_RETRY_COUNT: z.coerce.number().int().min(0).default(3),

  // Shopee Open Platform v2
  SHOPEE_BASE_URL: z.url().default('https://partner.shopeemobile.com'),
  SHOPEE_PARTNER_ID: z.string().regex(/^\d+$/, 'must be a number'),
  SHOPEE_PARTNER_KEY: secret(16),
  SHOPEE_SHOP_ID: z.string().regex(/^\d+$/, 'must be a number'),
  SHOPEE_ACCESS_TOKEN: secret(8),
  // Our push URL as registered with Shopee: part of the push signature (doc/05 row 5.6)
  SHOPEE_PUSH_URL: z.url(),
  // Shopee waits 3 s (doc/05 row 5.10); we give up earlier and reply non-2xx
  SHOPEE_PUSH_DEADLINE_MS: positiveInteger(2_500),
  // Only whitelisted shops get per-item refund amounts (doc/05 row 6.5)
  SHOPEE_PARTIAL_REFUND_WHITELIST: flag(false),

  // Lazada Open Platform
  LAZADA_BASE_URL: z.url().default('https://api.lazada.com.my/rest'),
  LAZADA_APP_KEY: z.string().min(1),
  LAZADA_APP_SECRET: secret(16),
  LAZADA_ACCESS_TOKEN: secret(8),
  // Pull from (last success - overlap); after a restart, look back this far
  LAZADA_PULL_OVERLAP_MINUTES: positiveInteger(60),
  LAZADA_STARTUP_LOOKBACK_HOURS: positiveInteger(72),

  // Sync jobs. Off in tests and npm scripts, which call the jobs directly
  SYNC_JOBS_ENABLED: flag(true),
  CHANNEL_POLL_INTERVAL_MINUTES: positiveInteger(30),
  ESIM_SYNC_INTERVAL_SECONDS: positiveInteger(60),
  ESIM_BUYING_QUERY_MINUTES: positiveInteger(10),
  ESIM_READY_REDELIVER_MINUTES: positiveInteger(2),
  ESIM_PENDING_REORDER_MINUTES: positiveInteger(2),
  ESIM_RETRY_INTERVAL_MINUTES: positiveInteger(5),
  ESIM_MAX_WAIT_HOURS: positiveInteger(24),
  ESIM_SYNC_BATCH: positiveInteger(50),
  PRICE_SYNC_INTERVAL_SECONDS: positiveInteger(300),
  PRICE_SYNC_BATCH: positiveInteger(20),
  // First wait before pushing a listing again; each next wait doubles
  PRICE_PUSH_RETRY_BASE_MS: positiveInteger(1_000),
});

export type Env = z.output<typeof envSchema>;
