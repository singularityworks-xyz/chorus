export async function measure(actions: Array<() => Promise<unknown>>) {
  const results = await Promise.allSettled(
    actions.map(async (action) => {
      const start = performance.now();
      await action();
      return performance.now() - start;
    })
  );
  const samples = results.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : []
  );
  return { samples, failed: results.length - samples.length };
}

export type Measurements = Awaited<ReturnType<typeof measure>>;

export function summarize(rounds: Measurements[], budgetMs: number) {
  const samples = rounds
    .flatMap((round) => round.samples)
    .sort((a, b) => a - b);
  const failed = rounds.reduce((total, round) => total + round.failed, 0);
  const p95Ms = samples[Math.ceil(samples.length * 0.95) - 1] ?? null;
  return {
    successful: samples.length,
    failed,
    p95Ms,
    budgetMs,
    maxMs: samples.at(-1) ?? null,
    pass: failed === 0 && p95Ms !== null && p95Ms < budgetMs,
  };
}
