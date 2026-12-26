export class Latencies {
  readonly #counts = new Map<number, number>();
  #samples = 0;
  #max = 0;

  record(ms: number) {
    const bucket = Math.max(0, Math.ceil(ms));
    this.#counts.set(bucket, (this.#counts.get(bucket) ?? 0) + 1);
    this.#samples++;
    this.#max = Math.max(this.#max, bucket);
  }

  summary() {
    let remaining = Math.ceil(0.95 * this.#samples);
    let p95Ms = 0;
    for (const [ms, count] of [...this.#counts].sort(([a], [b]) => a - b)) {
      remaining -= count;
      if (remaining <= 0) {
        p95Ms = ms;
        break;
      }
    }
    return { samples: this.#samples, maxMs: this.#max, p95Ms };
  }
}

export function assessSoak(summary: {
  elapsedMs: number;
  durationMs: number;
  moves: number;
  expectedReplays: number;
  delivery: ReturnType<Latencies["summary"]>;
  replay: ReturnType<Latencies["summary"]>;
  matches: number;
  sockets: number;
  expectedSockets: number;
  pending: number;
  dropped: number;
}) {
  const failures: string[] = [];
  if (summary.elapsedMs < summary.durationMs) {
    failures.push("duration");
  }
  if (summary.moves < (summary.elapsedMs * 49) / 1000) {
    failures.push("workload");
  }
  if (
    summary.delivery.samples < 2 * summary.moves ||
    summary.delivery.p95Ms > 200
  ) {
    failures.push("delivery");
  }
  if (
    summary.expectedReplays === 0 ||
    summary.replay.samples !== summary.expectedReplays ||
    summary.replay.p95Ms > 5000
  ) {
    failures.push("recovery");
  }
  if (
    summary.matches !== summary.expectedSockets ||
    summary.sockets !== summary.expectedSockets
  ) {
    failures.push("convergence");
  }
  if (summary.pending || summary.dropped) {
    failures.push("delivery backlog");
  }
  return failures;
}
