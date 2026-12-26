import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHost } from "./host";
import { Latencies } from "./metrics";

function p95(values: number[]) {
  const ordered = [...values].sort((a, b) => a - b);
  return ordered[Math.ceil(values.length * 0.95) - 1];
}

// Use the same authenticated local mirror and SQLite mutation path in both runs.
async function run(directory: string, remoteClients: 0 | 2, seconds: number) {
  const localDelivery = new Latencies();
  const remoteDelivery = new Latencies();
  const commitMs: number[] = [];
  const host = await startHost(directory, remoteDelivery, new Latencies(), {
    localDelivery,
    remoteClients,
  });
  try {
    const start = performance.now();
    const count = seconds * 50;
    for (let i = 0; i < count; i++) {
      const delay = start + i * 20 - performance.now();
      if (delay > 0) {
        await Bun.sleep(Math.ceil(delay));
      }
      const tick = performance.now();
      await host.move();
      commitMs.push(performance.now() - tick);
    }
    const elapsedMs = performance.now() - start;
    const deadline = performance.now() + 5000;
    while (
      host.matches() !== remoteClients + 1 &&
      performance.now() < deadline
    ) {
      await Bun.sleep(5);
    }
    const { clients, coalescerDepth, droppedFrames } = host.hub.stats();
    const local = localDelivery.summary();
    const remote = remoteDelivery.summary();
    if (
      clients !== remoteClients + 1 ||
      host.matches() !== clients ||
      coalescerDepth ||
      droppedFrames ||
      local.samples !== count ||
      remote.samples !== remoteClients * count ||
      elapsedMs > seconds * 1050
    ) {
      throw new Error("Local control workload or delivery failed");
    }
    return {
      remoteClients,
      elapsedMs,
      commitP95Ms: p95(commitMs),
      local,
      remote,
    };
  } finally {
    await host.close();
  }
}

export async function compareLocalDelivery(round: number, seconds: number) {
  const root = mkdtempSync(join(tmpdir(), "chorus-local-control-"));
  const order: (0 | 2)[] = round % 2 === 1 ? [0, 2] : [2, 0];
  const results: Awaited<ReturnType<typeof run>>[] = [];
  try {
    for (const remoteClients of order) {
      results.push(
        await run(join(root, String(remoteClients)), remoteClients, seconds)
      );
    }
    return results;
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
}

if (import.meta.main) {
  for (let round = 1; round <= 10; round++) {
    const results = await compareLocalDelivery(round, 10);
    console.log(JSON.stringify({ round, results }));
  }
}
