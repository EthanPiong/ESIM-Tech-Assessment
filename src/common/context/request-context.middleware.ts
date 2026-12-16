import { Injectable, type NestMiddleware } from '@nestjs/common';
import { newRequestId, runWithContext } from './request-context.js';

/**
 * Gives every HTTP request its own requestId for logs.
 * Generated here, never taken from the caller, so ids cannot collide.
 */
@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  use(_request: unknown, _response: unknown, next: () => void): void {
    runWithContext({ requestId: newRequestId() }, next);
  }
}
