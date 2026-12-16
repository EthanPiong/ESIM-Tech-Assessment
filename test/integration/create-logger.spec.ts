import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { createLogger } from '../../src/common/logger/create-logger.js';

function memoryStream(): {
  stream: Writable;
  lines: () => Record<string, unknown>[];
} {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, done) {
      chunks.push(String(chunk));
      done();
    },
  });
  return {
    stream,
    lines: () =>
      chunks
        .join('')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
  };
}

const env = {
  NODE_ENV: 'production' as const,
  LOG_LEVEL: 'warn' as const,
  LOG_DIR: 'logs',
  LOG_RETENTION_DAYS: 14,
};

describe('createLogger', () => {
  it('writes one JSON object per line with level and ISO time', () => {
    const memory = memoryStream();
    createLogger(env, memory.stream).error(
      { orderId: 'o1', stage: 'SPLIT' },
      'boom',
    );
    const [line] = memory.lines();
    expect(line).toMatchObject({
      level: 50,
      orderId: 'o1',
      stage: 'SPLIT',
      msg: 'boom',
    });
    expect(String(line.time)).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('drops lines below LOG_LEVEL (default warn: only problems are logged)', () => {
    const memory = memoryStream();
    const logger = createLogger(env, memory.stream);
    logger.info('normal flow');
    logger.warn('problem');
    expect(memory.lines().map((line) => line.msg)).toEqual(['problem']);
  });

  it('redacts secrets, signatures, QR codes and emails at any depth', () => {
    const memory = memoryStream();
    createLogger(env, memory.stream).error({
      sign: 'abc',
      email: 'buyer@example.com',
      response: { data: { qrCode: 'LPA:1$x$y', appSecret: 's' } },
    });
    const text = JSON.stringify(memory.lines()[0]);
    expect(text).not.toMatch(/abc|buyer@example\.com|LPA:1|"s"/);
    expect(text.match(/\[REDACTED\]/g)).toHaveLength(4);
  });

  it('writes a dated file under LOG_DIR', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'esim-logs-'));
    const logger = createLogger({ ...env, LOG_DIR: dir });
    logger.error({ orderId: 'o2' }, 'written to file');

    // pino-roll names files by the local date, not UTC: just after local
    // midnight in UTC+8 the UTC date is still yesterday
    const today = new Date().toLocaleDateString('en-CA');
    let content = '';
    for (let i = 0; i < 50 && !content.includes('written to file'); i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const file = readdirSync(dir).find((fileName) =>
        fileName.startsWith(`app.${today}`),
      );
      if (file) content = readFileSync(join(dir, file), 'utf8');
    }
    expect(content).toContain('"orderId":"o2"');
  });
});

describe('log context', () => {
  it('adds requestId, orderId and esimId of the current work', async () => {
    const { runWithContext } =
      await import('../../src/common/context/request-context.js');
    const memory = memoryStream();
    runWithContext({ requestId: 'r-9', orderId: 'o-9', esimId: 'e-9' }, () => {
      createLogger(env, memory.stream).error({ stage: 'DELIVER' }, 'failed');
    });
    expect(memory.lines()[0]).toMatchObject({
      requestId: 'r-9',
      orderId: 'o-9',
      esimId: 'e-9',
      stage: 'DELIVER',
    });
  });
});
