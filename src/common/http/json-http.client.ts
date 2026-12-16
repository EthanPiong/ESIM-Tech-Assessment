import { RateLimiter } from './rate-limiter.js';

/** The request never got an answer: timed out or the connection failed. */
export class HttpTransportError extends Error {
  constructor(
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'HttpTransportError';
  }
}

/** The other side answered with a non-2xx HTTP status. */
export class HttpStatusError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    // Long bodies are cut so one bad reply cannot flood the log
    super(`HTTP ${status}: ${body.slice(0, 2000)}`);
    this.name = 'HttpStatusError';
  }
}

/** No answer, a server error or "too many requests": worth trying again soon */
export function isTemporaryHttpFailure(error: unknown): boolean {
  return (
    error instanceof HttpTransportError ||
    (error instanceof HttpStatusError &&
      (error.status >= 500 || error.status === 429))
  );
}

export interface JsonRequest {
  method: 'GET' | 'POST';
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs: number;
}

/**
 * The one way integrations call out: a timeout on every call and
 * an optional rate limiter per endpoint. Retry rules depend on each API's
 * error codes, so they live in the integration, not here.
 */
export async function requestJson<T>(
  request: JsonRequest,
  limiter?: RateLimiter,
): Promise<T> {
  await limiter?.wait();
  let response: Response;
  try {
    response = await fetch(request.url, {
      method: request.method,
      headers: {
        'Content-Type': 'application/json;charset=UTF-8',
        ...request.headers,
      },
      body:
        request.body === undefined ? undefined : JSON.stringify(request.body),
      signal: AbortSignal.timeout(request.timeoutMs),
    });
  } catch (error) {
    throw new HttpTransportError(
      `${request.method} ${new URL(request.url).pathname} failed`,
      error,
    );
  }
  const text = await response.text();
  if (!response.ok) throw new HttpStatusError(response.status, text);
  try {
    return JSON.parse(text) as T;
  } catch (error) {
    throw new HttpTransportError(
      `invalid JSON from ${new URL(request.url).pathname}`,
      error,
    );
  }
}
