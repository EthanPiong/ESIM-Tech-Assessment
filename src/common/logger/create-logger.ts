import { join } from 'node:path';
import pino, {
  type DestinationStream,
  type Logger,
  type LoggerOptions,
} from 'pino';
import type { Env } from '../../config/env.schema.js';
import { currentContext } from '../context/request-context.js';

type LoggerEnv = Pick<
  Env,
  'NODE_ENV' | 'LOG_LEVEL' | 'LOG_DIR' | 'LOG_RETENTION_DAYS'
>;

/**
 * Fields that must never reach a log: secrets, signatures,
 * eSIM QR codes and buyer emails. Covered at the top level and up to three
 * levels deep, which is as deep as our log payloads go.
 */
const SENSITIVE_KEYS = [
  'password',
  'secret',
  'appSecret',
  'apiKey',
  'partnerKey',
  'accessToken',
  'refreshToken',
  'authorization',
  'sign',
  'signature',
  'qrCode',
  'email',
];
export const REDACT_PATHS = SENSITIVE_KEYS.flatMap((key) => [
  key,
  `*.${key}`,
  `*.*.${key}`,
  `*.*.*.${key}`,
]);

export function buildLoggerOptions(env: LoggerEnv): LoggerOptions {
  return {
    level: env.LOG_LEVEL,
    base: undefined,
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
    // requestId, orderId and esimId of the work in progress
    mixin: () => ({ ...currentContext() }),
  };
}

/**
 * Writes JSON lines to logs/app.<yyyy-MM-dd>.<n>.log, one file per day, and
 * keeps LOG_RETENTION_DAYS days. The console gets a readable copy
 * in development and plain JSON otherwise.
 * `level` stays pino's number (30 info, 40 warn, 50 error): multi-target
 * transports route lines by it.
 * Tests pass their own stream, and NODE_ENV=test logs to stdout only, so
 * test runs never write into logs/.
 */
export function createLogger(
  env: LoggerEnv,
  stream?: DestinationStream,
): Logger {
  const options = buildLoggerOptions(env);
  if (stream) return pino(options, stream);
  if (env.NODE_ENV === 'test') return pino(options);

  const transport = pino.transport({
    targets: [
      {
        target: 'pino-roll',
        level: env.LOG_LEVEL,
        options: {
          file: join(env.LOG_DIR, 'app'),
          frequency: 'daily',
          dateFormat: 'yyyy-MM-dd',
          mkdir: true,
          // count = files kept besides the active one
          limit: {
            count: env.LOG_RETENTION_DAYS - 1,
            removeOtherLogFiles: true,
          },
        },
      },
      env.NODE_ENV === 'development'
        ? {
            target: 'pino-pretty',
            level: env.LOG_LEVEL,
            options: { colorize: true },
          }
        : {
            target: 'pino/file',
            level: env.LOG_LEVEL,
            options: { destination: 1 },
          },
    ],
  });
  return pino(options, transport);
}
