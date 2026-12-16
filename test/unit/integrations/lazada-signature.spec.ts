import { createHmac } from 'node:crypto';
import {
  hasValidLazadaPushSignature,
  signLazadaRequest,
} from '../../../src/integrations/lazada/lazada-signature.js';

const appSecret = 'test-lazada-app-secret';

describe('Lazada signatures', () => {
  it('signs path + sorted name/value pairs, uppercase hex', () => {
    const expected = createHmac('sha256', appSecret)
      .update('/order/getapp_key100002order_id123timestamp1700000000000')
      .digest('hex')
      .toUpperCase();
    expect(
      signLazadaRequest(
        '/order/get',
        { timestamp: '1700000000000', order_id: '123', app_key: '100002' },
        appSecret,
      ),
    ).toBe(expected);
  });

  it('accepts a push signed over app_key + raw body (doc/06 row 4.3)', () => {
    const rawBody = Buffer.from(
      '{"message_type":0,"data":{"trade_order_id":"123","order_status":"pending"}}',
    );
    const authorization = createHmac('sha256', appSecret)
      .update(`100002${rawBody.toString()}`)
      .digest('hex');
    const check = (body: Buffer, header: string | undefined) =>
      hasValidLazadaPushSignature({
        appKey: '100002',
        rawBody: body,
        authorization: header,
        appSecret,
      });

    expect(check(rawBody, authorization)).toBe(true);
    expect(check(rawBody, authorization.toUpperCase())).toBe(true);
    expect(
      check(
        Buffer.from(rawBody.toString().replace('123', '124')),
        authorization,
      ),
    ).toBe(false);
    expect(check(rawBody, undefined)).toBe(false);
  });
});
