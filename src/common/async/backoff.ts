/**
 * Exponential backoff: wait `baseMs` before the first retry, then twice as
 * long before each next one (1 s, 2 s, 4 s ... for a base of 1 s), so a
 * channel having trouble is not hit again straight away.
 */
export function backoffDelay(retry: number, baseMs: number): number {
  return baseMs * 2 ** (retry - 1);
}

export function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
