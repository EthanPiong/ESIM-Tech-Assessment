import { readFileSync } from 'node:fs';
import { ConfigModule } from '@nestjs/config';
import { configModuleOptions } from '../../src/config/config.module.js';
import { envSchema } from '../../src/config/env.schema.js';

const required = {
  DATABASE_URL: 'postgresql://esim:esim@localhost:5433/esim_test',
  ADMIN_API_KEY: 'x'.repeat(16),
  REQUEST_ID_SECRET: 'y'.repeat(32),
  PROVIDER_ACCOUNT_ID: 'CHANNEL_001',
  PROVIDER_SECRET: 'p'.repeat(8),
  SHOPEE_PARTNER_ID: '1',
  SHOPEE_PARTNER_KEY: 's'.repeat(16),
  SHOPEE_SHOP_ID: '2',
  SHOPEE_ACCESS_TOKEN: 't'.repeat(8),
  SHOPEE_PUSH_URL: 'http://localhost:3000/webhooks/channels/shopee',
  LAZADA_APP_KEY: '3',
  LAZADA_APP_SECRET: 'l'.repeat(16),
  LAZADA_ACCESS_TOKEN: 'a'.repeat(8),
};

describe('envSchema', () => {
  it('fills the brief defaults when only required keys are set', () => {
    const env = envSchema.parse(required);
    expect(env.PRICE_MARKUP).toBe('1.5');
    expect(env.PROVIDER_CURRENCY).toBe('USD');
    expect(env.CHANNEL_CURRENCY_SHOPEE).toBe('MYR');
    expect(env.PORT).toBe(3000);
    expect(env.LOG_LEVEL).toBe('warn');
    expect(env.SYNC_JOBS_ENABLED).toBe(true);
    expect(env.SHOPEE_PARTIAL_REFUND_WHITELIST).toBe(false);
  });

  it.each(['0', '-1', 'abc', '1.5.1'])('rejects markup %s', (markup) => {
    const result = envSchema.safeParse({ ...required, PRICE_MARKUP: markup });
    expect(result.success).toBe(false);
  });

  it.each(['myr', 'US', 'USDT'])('rejects currency code %s', (code) => {
    const result = envSchema.safeParse({
      ...required,
      PROVIDER_CURRENCY: code,
    });
    expect(result.success).toBe(false);
  });

  it('rejects an unknown time zone', () => {
    const result = envSchema.safeParse({
      ...required,
      REPORT_TIME_ZONE: 'Mars/Olympus',
    });
    expect(result.success).toBe(false);
  });
});

// Missing or invalid env stops startup and names the key
describe('config_invalidEnv_failsFast', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('fails when a required key is empty', async () => {
    vi.stubEnv('ADMIN_API_KEY', '');
    await expect(ConfigModule.forRoot(configModuleOptions)).rejects.toThrow(
      /ADMIN_API_KEY/,
    );
  });

  it('fails when the markup is not positive', async () => {
    vi.stubEnv('PRICE_MARKUP', '0');
    await expect(ConfigModule.forRoot(configModuleOptions)).rejects.toThrow(
      /PRICE_MARKUP/,
    );
  });
});

// .env.example lists exactly the keys the schema reads
describe('env example', () => {
  it('matches the schema keys', () => {
    const exampleKeys = readFileSync('.env.example', 'utf8')
      .split(/\r?\n/)
      .filter((line) => /^[A-Z0-9_]+=/.test(line))
      .map((line) => line.split('=')[0])
      .sort();
    expect(exampleKeys).toEqual(Object.keys(envSchema.shape).sort());
  });
});
