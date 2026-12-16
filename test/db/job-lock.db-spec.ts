import { Test } from '@nestjs/testing';
import { AppConfigModule } from '../../src/config/config.module.js';
import { JobLockRepository } from '../../src/common/locks/job-lock.repository.js';
import { LocksModule } from '../../src/common/locks/locks.module.js';

describe('JobLockRepository (T7)', () => {
  it('syncJobs_singleRunner: a second runner skips while the first holds the lock', async () => {
    const [first, second] = await Promise.all(
      [0, 1].map(async () => {
        const moduleRef = await Test.createTestingModule({
          imports: [AppConfigModule, LocksModule],
        }).compile();
        await moduleRef.init();
        return moduleRef;
      }),
    );
    const firstLock = first.get(JobLockRepository);
    const secondLock = second.get(JobLockRepository);

    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let started!: () => void;
    const firstStarted = new Promise<void>((resolve) => (started = resolve));
    const firstRun = firstLock.runExclusive('esim-sync', async () => {
      started();
      await held;
    });
    await firstStarted;

    const secondWork = vi.fn(async () => {});
    expect(await secondLock.runExclusive('esim-sync', secondWork)).toBe(false);
    expect(secondWork).not.toHaveBeenCalled();
    // A different job is not blocked
    expect(await secondLock.runExclusive('price-sync', async () => {})).toBe(
      true,
    );

    release();
    expect(await firstRun).toBe(true);
    expect(await secondLock.runExclusive('esim-sync', secondWork)).toBe(true);
    expect(secondWork).toHaveBeenCalledOnce();

    await Promise.all([first.close(), second.close()]);
  });
});
