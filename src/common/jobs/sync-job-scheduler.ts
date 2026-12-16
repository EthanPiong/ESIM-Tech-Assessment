import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import type { Env } from '../../config/env.schema.js';
import { runWithContext } from '../context/request-context.js';
import { JobLockRepository } from '../locks/job-lock.repository.js';
import { AppLogger } from '../logger/app-logger.service.js';

/**
 * Runs a sync job round every `intervalMs` inside the service process
 *: one runner at a time across instances (advisory lock), a fresh
 * requestId per round, and a failed round never stops the next one.
 * Off when SYNC_JOBS_ENABLED=false (tests, npm scripts).
 */
@Injectable()
export class SyncJobScheduler {
  constructor(
    private readonly registry: SchedulerRegistry,
    private readonly locks: JobLockRepository,
    private readonly config: ConfigService<Env, true>,
    private readonly logger: AppLogger,
  ) {}

  schedule(
    name: string,
    intervalMs: number,
    round: () => Promise<unknown>,
  ): void {
    if (!this.config.get('SYNC_JOBS_ENABLED', { infer: true })) return;
    let busy = false;
    const timer = setInterval(() => {
      if (busy) return;
      busy = true;
      void runWithContext({}, () =>
        this.locks.runExclusive(name, async () => {
          await round();
        }),
      )
        .catch((error: unknown) => {
          this.logger.pino.error(
            { err: error, stage: name },
            `${name} round failed`,
          );
        })
        .finally(() => {
          busy = false;
        });
    }, intervalMs);
    this.registry.addInterval(name, timer);
  }
}
