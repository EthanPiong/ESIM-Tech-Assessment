import { createHash } from 'node:crypto';

/**
 * A second, independent signer for the mock provider, written straight from
 * provider-api 7.5 plus our array rule. Tests sign with this and our
 * code verifies with its own implementation, so a shared bug cannot hide.
 */
export function signLikeProvider(
  body: Record<string, unknown>,
  secret: string,
): string {
  const pairs: [string, string][] = [];
  const walk = (prefix: string, node: unknown) => {
    if (node === null || node === undefined || node === '') return;
    if (typeof node === 'object') {
      const entries = Array.isArray(node)
        ? node.map((item, index) => [String(index), item] as const)
        : Object.entries(node);
      for (const [key, child] of entries)
        walk(prefix ? `${prefix}.${key}` : key, child);
      return;
    }
    pairs.push([prefix, String(node as string | number | boolean)]);
  };
  const { sign: _ignored, ...unsigned } = body;
  walk('', unsigned);
  const joined = pairs
    .map(([key, value]) => key + value)
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
    .join('');
  return createHash('md5').update(`${secret}${joined}${secret}`).digest('hex');
}

/** Returns the body with its `sign` field set. */
export function signedProviderEvent<T extends Record<string, unknown>>(
  body: T,
  secret: string,
): T & { sign: string } {
  return { ...body, sign: signLikeProvider(body, secret) };
}
