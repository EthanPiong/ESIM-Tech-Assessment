import type { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../../app.module.js';
import { runWithContext } from '../../common/context/request-context.js';
import { AppLogger } from '../../common/logger/app-logger.service.js';

/**
 * Entry for `npm run` scripts: a NestJS standalone application (no HTTP port)
 * that calls the same services as the API and the scheduled jobs.
 * The scheduled jobs stay off here: a script runs one round itself.
 */
export async function runCli(
  name: string,
  task: (app: INestApplicationContext) => Promise<string>,
): Promise<void> {
  process.env.SYNC_JOBS_ENABLED = 'false';
  const app = await NestFactory.createApplicationContext(AppModule, {
    bufferLogs: true,
  });
  app.useLogger(app.get(AppLogger));
  try {
    // Every log line of this run shares one requestId
    const summary = await runWithContext({}, () => task(app));
    process.stdout.write(`${name}: ${summary}\n`);
  } catch (error) {
    app
      .get(AppLogger)
      .pino.error({ err: error, stage: name }, `${name} failed`);
    process.exitCode = 1;
  } finally {
    await app.close();
  }
}
