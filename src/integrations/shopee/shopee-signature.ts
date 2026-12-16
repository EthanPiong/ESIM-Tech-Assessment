import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Shop-level API signature, Shopee Open Platform v2 "Authorization and
 * Authentication": HMAC-SHA256 over partner_id + api path + timestamp +
 * access_token + shop_id, keyed by the partner key, hex encoded.
 */
export function signShopeeRequest(input: {
  partnerId: string;
  path: string;
  timestamp: number;
  accessToken: string;
  shopId: string;
  partnerKey: string;
}): string {
  const base = `${input.partnerId}${input.path}${input.timestamp}${input.accessToken}${input.shopId}`;
  return createHmac('sha256', input.partnerKey).update(base).digest('hex');
}

/**
 * Push signature (doc/05 row 5.6): HMAC-SHA256 of "<our push URL>|<raw body>"
 * with the partner key, hex encoded, sent in the Authorization header.
 * The raw body is used as received: re-serialised JSON may differ.
 */
export function hasValidShopeePushSignature(input: {
  pushUrl: string;
  rawBody: Buffer;
  authorization: string | undefined;
  partnerKey: string;
}): boolean {
  if (!input.authorization) return false;
  const expected = createHmac('sha256', input.partnerKey)
    .update(Buffer.concat([Buffer.from(`${input.pushUrl}|`), input.rawBody]))
    .digest('hex');
  const received = Buffer.from(input.authorization.trim().toLowerCase());
  return (
    received.length === expected.length &&
    timingSafeEqual(received, Buffer.from(expected))
  );
}
