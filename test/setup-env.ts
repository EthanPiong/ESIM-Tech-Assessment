import { TEST_DATABASE_URL } from './test-database-url.js';

// Tests always use the test database and fake secrets, whatever is in .env
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = TEST_DATABASE_URL;
process.env.SYNC_JOBS_ENABLED = 'false';
// Short waits between price push retries, so tests stay fast (20 ms, then 40 ms)
process.env.PRICE_PUSH_RETRY_BASE_MS = '20';
const fakeValues: Record<string, string> = {
  ADMIN_API_KEY: 'test-admin-key-0000',
  REQUEST_ID_SECRET: 'test-request-id-secret-000000000000',
  PROVIDER_ACCOUNT_ID: 'CHANNEL_TEST',
  PROVIDER_SECRET: 'test-provider-secret',
  SHOPEE_PARTNER_ID: '100001',
  SHOPEE_PARTNER_KEY: 'test-shopee-partner-key',
  SHOPEE_SHOP_ID: '200001',
  SHOPEE_ACCESS_TOKEN: 'test-shopee-token',
  SHOPEE_PUSH_URL: 'http://localhost:3000/webhooks/channels/shopee',
  LAZADA_APP_KEY: '100002',
  LAZADA_APP_SECRET: 'test-lazada-app-secret',
  LAZADA_ACCESS_TOKEN: 'test-lazada-token',
};
for (const [key, value] of Object.entries(fakeValues)) {
  process.env[key] = value;
}
