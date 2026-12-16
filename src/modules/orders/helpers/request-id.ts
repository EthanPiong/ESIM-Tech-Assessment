import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

/**
 * Website checkout ids: `<uuid>.<hmac>`, 69 characters
 * so they fit Order.channelRef (80). Signed, so a
 * buyer cannot invent one, and nothing is stored until the order is placed;
 * the id then becomes the order's channelRef and its unique key.
 */
export function issueRequestId(secret: string): string {
  const id = randomUUID();
  return `${id}.${sign(id, secret)}`;
}

export function hasValidRequestId(requestId: string, secret: string): boolean {
  const [id, signature, extra] = requestId.split('.');
  if (!id || !signature || extra !== undefined) return false;
  const expected = Buffer.from(sign(id, secret));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** HMAC-SHA256 cut to 128 bits: still far beyond guessing */
const SIGNATURE_LENGTH = 32;

function sign(id: string, secret: string): string {
  return createHmac('sha256', secret)
    .update(id)
    .digest('hex')
    .slice(0, SIGNATURE_LENGTH);
}
