export class DeviceBudget {
  readonly #buckets = new Map<string, { at: number; tokens: number }>();
  readonly #capacity: number;
  readonly #refillMs: number;

  constructor(capacity: number, refillMs: number) {
    this.#capacity = capacity;
    this.#refillMs = refillMs;
  }

  retryAfter(deviceId: string, now: number): number {
    for (const [id, bucket] of this.#buckets) {
      if (now - bucket.at >= this.#capacity * this.#refillMs) {
        this.#buckets.delete(id);
      }
    }
    const current = this.#buckets.get(deviceId);
    const tokens = current
      ? Math.min(
          this.#capacity,
          current.tokens + Math.max(0, now - current.at) / this.#refillMs
        )
      : this.#capacity;
    if (tokens < 1) {
      return Math.ceil(((1 - tokens) * this.#refillMs) / 1000);
    }
    this.#buckets.set(deviceId, { at: now, tokens: tokens - 1 });
    return 0;
  }
}

export function remoteMutationClass(method: string, path: string) {
  if (["GET", "HEAD", "OPTIONS"].includes(method) || path === "/auth/device") {
    return null;
  }
  if (
    path === "/auth/logout" ||
    (method === "DELETE" && path.startsWith("/auth/devices/")) ||
    ((path.startsWith("/tasks/") || path.startsWith("/boards/")) &&
      (path.endsWith("/abort") || path.endsWith("/pause")))
  ) {
    return "priority";
  }
  return "normal";
}
