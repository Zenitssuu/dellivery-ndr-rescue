// Sliding-window limiter: at most `limit` calls in any `windowMs`. One instance per TMS API key,
// because the TMS enforces 30 req/min per key. We default to 28 to leave headroom for clock skew.
export class SlidingWindowLimiter {
  constructor({ limit = 28, windowMs = 60_000, now = Date.now, sleep = defaultSleep } = {}) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
    this.sleep = sleep;
    this.stamps = [];
    this.queue = Promise.resolve();
    this.pausedUntil = 0;
  }

  // Calls are serialized through a promise chain so concurrent callers can't both grab the last slot.
  take() {
    const run = async () => {
      for (;;) {
        const t = this.now();
        if (t < this.pausedUntil) { await this.sleep(this.pausedUntil - t); continue; }
        this.stamps = this.stamps.filter((s) => t - s < this.windowMs);
        if (this.stamps.length < this.limit) { this.stamps.push(t); return; }
        await this.sleep(this.windowMs - (t - this.stamps[0]) + 5);
      }
    };
    const p = this.queue.then(run);
    this.queue = p.catch(() => {});
    return p;
  }

  // Server said 429 + Retry-After: hold every caller on this key until then.
  pauseFor(ms) {
    this.pausedUntil = Math.max(this.pausedUntil, this.now() + ms);
  }
}

const limiters = new Map();
export function limiterFor(apiKey, opts) {
  if (!limiters.has(apiKey)) limiters.set(apiKey, new SlidingWindowLimiter(opts));
  return limiters.get(apiKey);
}

export function defaultSleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
