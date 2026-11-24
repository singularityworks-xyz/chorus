const BURST = 6;
const REFILL_MS = 5000;
const PER_DEVICE = 5;
const PER_HOST = 25;

export class RemoteSocketAdmission {
  readonly #active = new Map<string, number>();
  readonly #attempts = new Map<string, { tokens: number; at: number }>();
  readonly #now: () => number;
  #total = 0;

  constructor(now = Date.now) {
    this.#now = now;
  }

  admit(deviceId: string): (() => void) | null {
    const now = this.#now();
    for (const [key, bucket] of this.#attempts) {
      if (now - bucket.at >= BURST * REFILL_MS) {
        this.#attempts.delete(key);
      }
    }
    const bucket = this.#attempts.get(deviceId);
    const tokens = bucket
      ? Math.min(
          BURST,
          bucket.tokens + Math.max(0, now - bucket.at) / REFILL_MS
        )
      : BURST;
    if (tokens < 1) {
      return null;
    }
    this.#attempts.set(deviceId, { tokens: tokens - 1, at: now });

    const count = this.#active.get(deviceId) ?? 0;
    if (count >= PER_DEVICE || this.#total >= PER_HOST) {
      return null;
    }

    this.#active.set(deviceId, count + 1);
    this.#total += 1;
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      this.#total -= 1;
      const current = this.#active.get(deviceId) ?? 1;
      if (current === 1) {
        this.#active.delete(deviceId);
      } else {
        this.#active.set(deviceId, current - 1);
      }
    };
  }
}
