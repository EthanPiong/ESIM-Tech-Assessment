/**
 * Spaces calls so no more than `perSecond` start in any second (provider 0429,
 * Lazada 901). In-process only: one instance runs the sync
 * jobs, so that is enough.
 */
export class RateLimiter {
  private nextSlot = 0;

  constructor(
    private readonly perSecond: number,
    private readonly now: () => number = Date.now,
    private readonly sleep: (milliseconds: number) => Promise<void> = (
      milliseconds,
    ) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  ) {}

  async wait(): Promise<void> {
    const gap = 1000 / this.perSecond;
    const current = this.now();
    const slot = Math.max(current, this.nextSlot);
    this.nextSlot = slot + gap;
    if (slot > current) await this.sleep(slot - current);
  }
}
