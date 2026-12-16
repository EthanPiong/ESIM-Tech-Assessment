import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';

/** Longest one job round may hold its lock (rounds are capped). */
const MAX_ROUND_MILLISECONDS = 10 * 60 * 1000;
// Room for the call still running when a round stops
const ROUND_STOP_MARGIN_MILLISECONDS = 2 * 60 * 1000;

/**
 * When a job round must stop starting new work, so it ends before its lock
 * is released. Real time: a job given a fake "now" still stops on time.
 */
export function roundStopTime(): number {
  return Date.now() + MAX_ROUND_MILLISECONDS - ROUND_STOP_MARGIN_MILLISECONDS;
}

/**
 * Single-runner lock for sync jobs, built on a PostgreSQL
 * transaction-level advisory lock: no table, and the lock is released by the
 * database even if the process dies mid-round.
 */
@Injectable()
export class JobLockRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Runs `work` only if no other process holds the lock named `name`.
   * Returns false when another runner has it; that round is skipped.
   */
  async runExclusive(
    name: string,
    work: () => Promise<void>,
  ): Promise<boolean> {
    const key = lockKey(name);
    return this.prisma.$transaction(
      async (transaction) => {
        const [{ locked }] = await transaction.$queryRaw<{ locked: boolean }[]>`
          SELECT pg_try_advisory_xact_lock(${key}::bigint) AS locked`;
        if (!locked) return false;
        await work();
        return true;
      },
      { maxWait: 5_000, timeout: MAX_ROUND_MILLISECONDS },
    );
  }
}

/** A stable 64-bit number for a lock name. */
function lockKey(name: string): bigint {
  return createHash('sha256')
    .update(`esim-job:${name}`)
    .digest()
    .readBigInt64BE(0);
}
