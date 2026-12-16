import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { currentContext, runWithContext } from '../context/request-context.js';
import { AppLogger } from '../logger/app-logger.service.js';

/**
 * Work that runs after a reply has been sent (buy after answering
 * a push; deliver after answering the provider webhook).
 * Errors are logged, never thrown at the caller; the sync jobs pick up
 * whatever did not finish, because every step's state is in the database.
 */
@Injectable()
export class BackgroundTasks implements OnApplicationShutdown {
  private readonly running = new Set<Promise<void>>();

  constructor(private readonly logger: AppLogger) {}

  run(stage: string, work: () => Promise<unknown>): void {
    const context = currentContext() ?? {};
    const task = new Promise<void>((resolve) => setImmediate(resolve))
      .then(() => runWithContext({ ...context }, work))
      .then(
        () => undefined,
        (error: unknown) => {
          this.logger.pino.error(
            { err: error, stage },
            `${stage} failed in the background`,
          );
        },
      )
      .finally(() => this.running.delete(task));
    this.running.add(task);
  }

  /** Waits until nothing is running; tests and shutdown use it. */
  async drain(): Promise<void> {
    while (this.running.size > 0) await Promise.all(this.running);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.drain();
  }
}
