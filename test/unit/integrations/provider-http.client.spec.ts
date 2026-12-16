import type { ConfigService } from '@nestjs/config';
import { signLikeProvider } from '../../support/provider-signer.js';
import type { Env } from '../../../src/config/env.schema.js';
import { InvalidProviderSignatureError } from '../../../src/integrations/provider/provider-client.interface.js';
import { ProviderHttpClient } from '../../../src/integrations/provider/provider-http.client.js';

const settings: Partial<Env> = {
  PROVIDER_BASE_URL: 'https://provider.test/openapi',
  PROVIDER_ACCOUNT_ID: 'CHANNEL_TEST',
  PROVIDER_SECRET: 'test-provider-secret',
  PROVIDER_TIMEOUT_MS: 1000,
  PROVIDER_RETRY_COUNT: 3,
};
const config = { get: (key: keyof Env) => settings[key] } as ConfigService<
  Env,
  true
>;

type Reply = object | Error;

/** Fakes fetch: token calls always succeed, other calls take the next reply */
function stubFetch(replies: Reply[]) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: { body: string }) => {
      const path = new URL(url).pathname.replace('/openapi', '');
      const body = JSON.parse(init.body) as Record<string, unknown>;
      calls.push({ path, body });
      if (path === '/oauth/token') {
        return new Response(
          JSON.stringify({
            code: '0000',
            data: { accessToken: `token-${calls.length}`, expires: 86400 },
          }),
        );
      }
      const reply = replies.shift();
      if (!reply) throw new Error(`no reply left for ${path}`);
      if (reply instanceof Error) throw reply;
      return new Response(JSON.stringify(reply));
    }),
  );
  return calls;
}

const request = {
  productCode: 'P-1',
  channelOrderNo: 'esim-1',
  providerKey: 'key-1',
};

describe('ProviderHttpClient', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('creates an order and caches the token', async () => {
    const calls = stubFetch([
      { code: '0000', data: { orderNo: 'PV1' } },
      { code: '0000', data: { orderNo: 'PV2' } },
    ]);
    const client = new ProviderHttpClient(config);
    expect(await client.createOrder(request)).toEqual({
      outcome: 'ACCEPTED',
      providerRef: 'PV1',
    });
    await client.createOrder({ ...request, providerKey: 'key-2' });
    expect(calls.filter((call) => call.path === '/oauth/token')).toHaveLength(
      1,
    );
    expect(calls[1].body).toEqual({
      productCode: 'P-1',
      channelOrderNo: 'esim-1',
      idempotencyKey: 'key-1',
    });
  });

  it('O6: retries a timeout with the same idempotencyKey', async () => {
    const calls = stubFetch([
      new TypeError('fetch failed'),
      { code: '2000' },
      { code: '0000', data: { orderNo: 'PV1' } },
    ]);
    const result = await new ProviderHttpClient(config).createOrder(request);
    expect(result).toEqual({ outcome: 'ACCEPTED', providerRef: 'PV1' });
    const keys = calls
      .filter((call) => call.path.endsWith('order/create'))
      .map((call) => call.body.idempotencyKey);
    expect(keys).toEqual(['key-1', 'key-1', 'key-1']);
  });

  it('gives up after the configured retries and reports it as retryable', async () => {
    stubFetch([
      { code: '0429' },
      { code: '0429' },
      { code: '0429' },
      { code: '0429' },
    ]);
    expect(await new ProviderHttpClient(config).createOrder(request)).toEqual({
      outcome: 'RETRYABLE',
      code: '0429',
    });
  });

  it('O7: subCode 5000 means still processing', async () => {
    stubFetch([{ code: '5000', subCode: '5000' }]);
    expect(await new ProviderHttpClient(config).createOrder(request)).toEqual({
      outcome: 'IN_PROGRESS',
    });
  });

  it.each(['4001', '4009', '4010', '4013', '5013'])(
    'rejects subCode %s without retrying',
    async (subCode) => {
      const calls = stubFetch([{ code: '5000', subCode }]);
      expect(await new ProviderHttpClient(config).createOrder(request)).toEqual(
        { outcome: 'REJECTED', code: subCode },
      );
      expect(
        calls.filter((call) => call.path.endsWith('order/create')),
      ).toHaveLength(1);
    },
  );

  it('gets a new token once on 2003', async () => {
    const calls = stubFetch([
      { code: '2003' },
      { code: '0000', data: { orderNo: 'PV1' } },
    ]);
    await new ProviderHttpClient(config).createOrder(request);
    expect(calls.filter((call) => call.path === '/oauth/token')).toHaveLength(
      2,
    );
  });

  it('finds an order by channelOrderNo and reads its profile status', async () => {
    stubFetch([
      {
        code: '0000',
        data: {
          list: [
            {
              orderNo: 'PV1',
              channelOrderNo: 'esim-1',
              profileStatus: 'nodownload',
              qrCode: 'LPA:1$x$y',
            },
          ],
        },
      },
      {
        code: '0000',
        data: {
          list: [
            {
              orderNo: 'PV2',
              channelOrderNo: 'esim-2',
              profileStatus: 'ungenerated',
            },
          ],
        },
      },
      { code: '0000', data: { list: [] } },
    ]);
    const client = new ProviderHttpClient(config);
    expect(await client.findOrder('esim-1')).toEqual({
      found: true,
      providerRef: 'PV1',
      profileStatus: 'issued',
      qrCode: 'LPA:1$x$y',
    });
    expect(await client.findOrder('esim-2')).toMatchObject({
      found: true,
      profileStatus: 'ungenerated',
      qrCode: null,
    });
    expect(await client.findOrder('esim-3')).toEqual({ found: false });
  });

  it('reads the enabled account balance', async () => {
    stubFetch([
      {
        code: '0000',
        data: {
          currency: 'USD',
          accountList: [
            { type: 'BASIC', status: 'ENABLE', balance: '99954.30' },
          ],
        },
      },
    ]);
    expect(await new ProviderHttpClient(config).getBalance()).toBe('99954.30');
  });

  describe('parseWebhook', () => {
    const client = new ProviderHttpClient(config);
    const sign = (body: Record<string, unknown>) => ({
      ...body,
      sign: signLikeProvider(body, 'test-provider-secret'),
    });

    it('reads a successful issue', () => {
      const event = sign({
        code: '0000',
        msg: 'success',
        data: {
          eventType: 1,
          idempotencyKey: 'key-1',
          orderInfo: { orderNo: 'PV1', qrCode: 'LPA:1$a$b' },
        },
      });
      expect(client.parseWebhook(event)).toEqual({
        kind: 'ISSUED',
        providerKey: 'key-1',
        providerRef: 'PV1',
        qrCode: 'LPA:1$a$b',
      });
    });

    it('reads a failed issue with its code', () => {
      const event = sign({
        code: '5044',
        msg: 'no card',
        data: { eventType: 1, idempotencyKey: 'key-1' },
      });
      expect(client.parseWebhook(event)).toEqual({
        kind: 'ISSUE_FAILED',
        providerKey: 'key-1',
        code: '5044',
      });
    });

    it('O22: ignores eventType 4 and 5', () => {
      const event = sign({
        code: '0000',
        data: {
          eventType: 5,
          data: [{ orderNo: 'PV1', orderStatus: 'INUSE' }],
        },
      });
      expect(client.parseWebhook(event)).toEqual({
        kind: 'IGNORED',
        eventType: 5,
      });
    });

    it('O10: refuses a bad signature', () => {
      expect(() =>
        client.parseWebhook({
          code: '0000',
          data: { eventType: 1 },
          sign: '0'.repeat(32),
        }),
      ).toThrow(InvalidProviderSignatureError);
      expect(() => client.parseWebhook('not an object')).toThrow(
        InvalidProviderSignatureError,
      );
    });
  });
});
