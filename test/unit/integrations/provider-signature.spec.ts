import { createHash } from 'node:crypto';
import { signLikeProvider } from '../../support/provider-signer.js';
import {
  hasValidProviderSignature,
  providerSignatureBase,
  signProviderPayload,
} from '../../../src/integrations/provider/provider-signature.js';

const secret = 'test-secret';
const md5 = (text: string) => createHash('md5').update(text).digest('hex');

describe('provider signature (provider-api 7.5)', () => {
  it('O13 providerSign_docExample: matches the documented example', () => {
    const body = { foo: 1, bar: 2, foo_bar: 3, foobar: 4, sign: 'x' };
    expect(providerSignatureBase(body)).toBe('bar2foo1foo_bar3foobar4');
    expect(signProviderPayload(body, secret)).toBe(
      md5(`${secret}bar2foo1foo_bar3foobar4${secret}`),
    );
  });

  it('O34 providerSign_arrayRule: dot paths, array indexes, no empty values or sign', () => {
    const body = {
      code: '0000',
      msg: '',
      timestamp: null,
      sign: 'ignored',
      data: {
        eventType: 4,
        data: [
          { iccid: '8997', iccidOrderList: ['PV1', 'PV2'], state: undefined },
        ],
      },
    };
    expect(providerSignatureBase(body)).toBe(
      [
        'code0000',
        'data.data.0.iccid8997',
        'data.data.0.iccidOrderList.0PV1',
        'data.data.0.iccidOrderList.1PV2',
        'data.eventType4',
      ].join(''),
    );
  });

  it('agrees with the independent signer the tests use', () => {
    const body = {
      code: '0000',
      msg: 'success',
      timestamp: '2025-11-10T14:26:05Z',
      data: {
        eventType: 1,
        idempotencyKey: '550e8400-e29b-41d4-a716-446655440000',
        orderInfo: { orderNo: 'PV1', qrCode: 'LPA:1$rsp$ABC', iccid: '8997' },
      },
    };
    expect(signProviderPayload(body, secret)).toBe(
      signLikeProvider(body, secret),
    );
  });

  it('O35 providerWebhook_badSign: any changed field breaks the signature', () => {
    const body = {
      code: '0000',
      data: {
        eventType: 1,
        idempotencyKey: 'k',
        orderInfo: { orderNo: 'PV1' },
      },
    };
    const signed = { ...body, sign: signProviderPayload(body, secret) };
    expect(hasValidProviderSignature(signed, secret)).toBe(true);
    expect(hasValidProviderSignature({ ...signed, code: '5044' }, secret)).toBe(
      false,
    );
    expect(
      hasValidProviderSignature(
        { ...signed, data: { ...body.data, idempotencyKey: 'other' } },
        secret,
      ),
    ).toBe(false);
    expect(hasValidProviderSignature(signed, 'wrong-secret')).toBe(false);
    expect(
      hasValidProviderSignature({ ...body, sign: 'not-hex' }, secret),
    ).toBe(false);
  });
});
