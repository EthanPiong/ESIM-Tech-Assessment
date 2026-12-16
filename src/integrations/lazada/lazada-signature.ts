import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * API request signature, Lazada Open Platform "Signature algorithm": sort all
 * parameters by name, join api path + name1value1name2value2..., HMAC-SHA256
 * with the app secret, uppercase hex.
 */
export function signLazadaRequest(
  path: string,
  parameters: Record<string, string>,
  appSecret: string,
): string {
  const joined = Object.keys(parameters)
    .sort()
    .map((name) => `${name}${parameters[name]}`)
    .join('');
  return createHmac('sha256', appSecret)
    .update(`${path}${joined}`)
    .digest('hex')
    .toUpperCase();
}

/**
 * Push signature (doc/06 row 4.3): HEX(HMAC-SHA256(app_key + raw body, app_secret))
 * in the Authorization header.
 */
export function hasValidLazadaPushSignature(input: {
  appKey: string;
  rawBody: Buffer;
  authorization: string | undefined;
  appSecret: string;
}): boolean {
  if (!input.authorization) return false;
  const expected = createHmac('sha256', input.appSecret)
    .update(Buffer.concat([Buffer.from(input.appKey), input.rawBody]))
    .digest('hex');
  const received = Buffer.from(input.authorization.trim().toLowerCase());
  return (
    received.length === expected.length &&
    timingSafeEqual(received, Buffer.from(expected))
  );
}
