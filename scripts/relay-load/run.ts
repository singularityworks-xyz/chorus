import { summarize } from "./metrics";
import { runRound } from "./round";

function report(results: Awaited<ReturnType<typeof runRound>>[]) {
  return {
    approval: summarize(
      results.map((r) => r.approval),
      250
    ),
    rates: summarize(
      results.map((r) => r.rates),
      50
    ),
    pairing: summarize(
      results.map((r) => r.pairing),
      300
    ),
  };
}

async function main() {
  const url = process.env.CHORUS_TEST_POSTGRES_URL;
  const rounds = Number(process.argv[2] ?? 30);
  if (!(url && Number.isInteger(rounds)) || rounds < 1 || rounds > 100) {
    throw new Error("requires disposable PostgreSQL URL and 1-100 rounds");
  }
  const providerDelayMs = Number(process.argv[3] ?? 0);
  if (
    !Number.isInteger(providerDelayMs) ||
    providerDelayMs < 0 ||
    providerDelayMs > 1000
  ) {
    throw new Error("invalid provider delay");
  }
  const workload = process.argv[4] ?? "distinct";
  if (workload !== "distinct" && workload !== "retry") {
    throw new Error("invalid workload");
  }
  const results: Awaited<ReturnType<typeof runRound>>[] = [];
  for (let i = 0; i < rounds; i++) {
    const result = await runRound(url, providerDelayMs, workload);
    console.log(
      JSON.stringify({
        round: i + 1,
        workload,
        setupMs: result.setupMs,
        ...report([result]),
      })
    );
    results.push(result);
  }
  const totals = report(results);
  const setup = results.map((r) => r.setupMs).sort((a, b) => a - b);
  console.log(
    JSON.stringify({
      rounds,
      workload,
      providerDelayMs,
      setupP95Ms: setup[Math.ceil(rounds * 0.95) - 1],
      ...totals,
    })
  );
  if (Object.values(totals).some((total) => !total.pass)) {
    process.exitCode = 1;
  }
}

await main().catch((error: unknown) => {
  console.error(
    error instanceof Error && error.message.startsWith("approval failures=")
      ? error.message
      : "Relay load failed. Check the loopback CHORUS_TEST_POSTGRES_URL and fixture setup."
  );
  process.exitCode = 1;
});
