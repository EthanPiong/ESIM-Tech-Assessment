import { createHmac } from 'node:crypto';
import {
  hasValidShopeePushSignature,
  signShopeeRequest,
} from '../../../src/integrations/shopee/shopee-signature.js';

const partnerKey = 'test-shopee-partner-key';
const pushUrl = 'https://shop.example/webhooks/channels/shopee';

describe('Shopee signatures', () => {
  it('signs partner_id + path + timestamp + access_token + shop_id', () => {
    const expected = createHmac('sha256', partnerKey)
      .update('100001/api/v2/order/get_order_detail1700000000token200001')
      .digest('hex');
    expect(
      signShopeeRequest({
        partnerId: '100001',
        path: '/api/v2/order/get_order_detail',
        timestamp: 1700000000,
        accessToken: 'token',
        shopId: '200001',
        partnerKey,
      }),
    ).toBe(expected);
  });

  it('accepts a push signed over "url|raw body" and nothing else (doc/05 row 5.6)', () => {
    const rawBody = Buffer.from(
      '{"code":3,"data":{"ordersn":"A1","status":"READY_TO_SHIP"}}',
    );
    const authorization = createHmac('sha256', partnerKey)
      .update(`${pushUrl}|${rawBody.toString()}`)
      .digest('hex');
    const check = (body: Buffer, header: string | undefined) =>
      hasValidShopeePushSignature({
        pushUrl,
        rawBody: body,
        authorization: header,
        partnerKey,
      });

    expect(check(rawBody, authorization)).toBe(true);
    expect(
      check(Buffer.from(rawBody.toString().replace('A1', 'A2')), authorization),
    ).toBe(false);
    expect(check(rawBody, undefined)).toBe(false);
    expect(check(rawBody, 'short')).toBe(false);
  });
});
