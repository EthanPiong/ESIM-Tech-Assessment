import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * Provider webhook signature (provider-api 7.5):
 * 1. every field except the top-level `sign`, skipping null and empty values;
 * 2. nested objects flattened with dot paths (`data.orderInfo.iccid`);
 * 3. `key + value` strings sorted ascending (ASCII), joined with no separator;
 * 4. md5(secret + joined + secret), 32-char lowercase hex.
 *
 * Arrays are not specified by the provider. Our rule: an array
 * index is one more path segment, e.g. `data.0.iccid`,
 * `data.0.iccidOrderList.0`. Why: it extends the documented object rule by
 * one step, loses nothing, and gives one fixed result. Only eventType 4 and 5
 * carry arrays, and we do not act on those; if the guess is wrong they fail
 * verification and the provider stops after 4 pushes (7.1). Change it here
 * once the provider confirms the real rule.
 */
export function providerSignatureBase(body: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(body)) {
    if (key === 'sign') continue;
    collect(key, value, parts);
  }
  return parts.sort().join('');
}

function collect(path: string, value: unknown, parts: string[]): void {
  if (value === null || value === undefined || value === '') return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => collect(`${path}.${index}`, item, parts));
    return;
  }
  if (typeof value === 'object') {
    for (const [key, child] of Object.entries(value))
      collect(`${path}.${key}`, child, parts);
    return;
  }
  parts.push(`${path}${String(value as string | number | boolean)}`);
}

export function signProviderPayload(
  body: Record<string, unknown>,
  secret: string,
): string {
  return createHash('md5')
    .update(secret + providerSignatureBase(body) + secret, 'utf8')
    .digest('hex');
}

export function hasValidProviderSignature(
  body: Record<string, unknown>,
  secret: string,
): boolean {
  const received = body.sign;
  if (typeof received !== 'string' || !/^[0-9a-f]{32}$/.test(received))
    return false;
  return timingSafeEqual(
    Buffer.from(received, 'utf8'),
    Buffer.from(signProviderPayload(body, secret), 'utf8'),
  );
}
