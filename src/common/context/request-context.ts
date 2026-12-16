import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

/**
 * Ids every log line carries: requestId from the entry point,
 * then orderId and esimId once they are known, so searching the log files
 * for an orderId finds the whole story of an order.
 */
export interface LogContext {
  requestId: string;
  orderId?: string;
  esimId?: string;
  channel?: string;
}

const storage = new AsyncLocalStorage<LogContext>();

export function newRequestId(): string {
  return randomUUID();
}

/** Runs work with its own context; nested calls start from a copy of the outer one. */
export function runWithContext<T>(
  context: Partial<LogContext>,
  work: () => T,
): T {
  const outer = storage.getStore();
  return storage.run({ requestId: newRequestId(), ...outer, ...context }, work);
}

/** Adds ids to the current context, e.g. once the order id is known. */
export function addToContext(
  fields: Partial<Omit<LogContext, 'requestId'>>,
): void {
  const current = storage.getStore();
  if (current) Object.assign(current, fields);
}

export function currentContext(): LogContext | undefined {
  return storage.getStore();
}
