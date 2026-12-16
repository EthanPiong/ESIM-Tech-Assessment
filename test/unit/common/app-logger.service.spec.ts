import { Writable } from 'node:stream';
import { AppLogger } from '../../../src/common/logger/app-logger.service.js';
import { createLogger } from '../../../src/common/logger/create-logger.js';

describe('AppLogger', () => {
  it('maps Nest error(message, stack, context) to one pino error line', () => {
    const chunks: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, done) {
        chunks.push(String(chunk));
        done();
      },
    });
    const pino = createLogger(
      {
        NODE_ENV: 'test',
        LOG_LEVEL: 'warn',
        LOG_DIR: 'logs',
        LOG_RETENTION_DAYS: 14,
      },
      stream,
    );
    const logger = new AppLogger(pino);
    logger.log('ignored at warn');
    logger.error('failed', 'Error: failed\n    at x', 'OrdersService');

    const lines = chunks
      .join('')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      level: 50,
      msg: 'failed',
      context: 'OrdersService',
      stack: 'Error: failed\n    at x',
    });
  });
});
