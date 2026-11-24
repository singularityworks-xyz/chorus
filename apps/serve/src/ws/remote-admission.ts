import { DeviceBudget } from "../auth/device-budget";

const BURST = 6;
const REFILL_MS = 5000;
const PER_DEVICE = 5;
const PER_HOST = 25;

export class RemoteSocketAdmission {
  readonly #active = new Map<string, number>();
  readonly #attempts = new DeviceBudget(BURST, REFILL_MS);
  readonly #now: () => number;
  #total = 0;

  constructor(now = Date.now) {
    this.#now = now;
  }

  admit(deviceId: string): (() => void) | null {
    if (this.#attempts.retryAfter(deviceId, this.#now()) > 0) {
      return null;
    }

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
