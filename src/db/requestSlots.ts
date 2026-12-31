/**
 * Bounded request-slot limiter for API requests that hold a dedicated
 * PostgreSQL tenant client. The slot limit is kept below the pool ceiling so
 * rate-limit queries, health probes and other short pool users always have
 * spare connections. Excess API requests wait briefly for a slot, then fail
 * fast with 503 instead of exhausting the pool and stalling health checks.
 */
export class RequestSlotLimiter {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(readonly limit: number) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error('RequestSlotLimiter limit must be a positive integer.');
    }
  }

  get activeCount(): number {
    return this.active;
  }

  get waitingCount(): number {
    return this.waiters.length;
  }

  async acquire(timeoutMs: number): Promise<boolean> {
    if (this.active < this.limit) {
      this.active += 1;
      return true;
    }
    return new Promise<boolean>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const grant = (): void => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        this.active += 1;
        resolve(true);
      };
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const index = this.waiters.indexOf(grant);
        if (index >= 0) this.waiters.splice(index, 1);
        resolve(false);
      }, timeoutMs);
      timer.unref?.();
      this.waiters.push(grant);
    });
  }

  release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.waiters.shift();
    if (next) next();
  }
}
