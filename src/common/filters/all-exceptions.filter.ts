import {
  Catch,
  HttpException,
  HttpStatus,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { AppLogger } from '../logger/app-logger.service.js';

export interface ErrorBody {
  statusCode: number;
  error: string;
  message: string | string[];
  /** 4xx only: details the caller needs, e.g. the warnings to confirm */
  [detail: string]: unknown;
}

/**
 * One error shape for every endpoint. Server errors are logged
 * with their stack and answered without internal details; client errors
 * (4xx) are the caller's problem and are not logged, and keep any extra
 * fields they carry (violations, warnings) so the caller can act on them.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly logger: AppLogger,
  ) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const { httpAdapter } = this.adapterHost;
    const httpContext = host.switchToHttp();
    const body = toErrorBody(exception);

    if (body.statusCode >= 500) {
      this.logger.pino.error(
        {
          err: exception,
          method: httpAdapter.getRequestMethod(httpContext.getRequest()),
          path: httpAdapter.getRequestUrl(httpContext.getRequest()),
        },
        exception instanceof Error ? exception.message : 'Unknown error',
      );
    }
    httpAdapter.reply(httpContext.getResponse(), body, body.statusCode);
  }
}

export function toErrorBody(exception: unknown): ErrorBody {
  if (!(exception instanceof HttpException)) {
    return {
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      error: 'Internal Server Error',
      message: 'Internal server error',
    };
  }
  const statusCode = exception.getStatus();
  const response = exception.getResponse();
  if (typeof response === 'string') {
    return { statusCode, error: exception.name, message: response };
  }
  const { error, message, ...details } = response as Partial<ErrorBody>;
  return {
    ...(statusCode < 500 ? details : {}),
    statusCode,
    error: error ?? exception.name,
    message: message ?? exception.message,
  };
}
