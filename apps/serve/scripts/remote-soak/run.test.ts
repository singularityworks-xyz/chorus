import { expect, test } from "bun:test";
import { compareLocalDelivery } from "./control";
import { assessSoak, Latencies } from "./metrics";
import { runSoak } from "./run";

test("uses nearest rank over the full sample and rounds latency up", () => {
  const times = new Latencies();
  times.record(999);
  for (let i = 0; i < 19; i++) {
    times.record(5.4);
  }
  expect(times.summary()).toEqual({ maxMs: 999, p95Ms: 6, samples: 20 });
});

test("fails short, slow, incomplete or backed up runs", () => {
  const summary = {
    elapsedMs: 990,
    durationMs: 1000,
    moves: 45,
    expectedReplays: 2,
    delivery: { samples: 90, maxMs: 300, p95Ms: 201 },
    replay: { samples: 2, maxMs: 6000, p95Ms: 5001 },
    matches: 3,
    sockets: 4,
    expectedSockets: 4,
    pending: 1,
    dropped: 0,
  };
  expect(assessSoak(summary)).toEqual([
    "duration",
    "workload",
    "delivery",
    "recovery",
    "convergence",
    "delivery backlog",
  ]);
  expect(
    assessSoak({
      ...summary,
      delivery: { samples: 0, maxMs: 0, p95Ms: 0 },
      replay: { samples: 0, maxMs: 0, p95Ms: 0 },
    })
  ).toContain("recovery");
});

test("isolated workspaces replay a missed move and converge on both clients", async () => {
  const report = await runSoak({ hosts: 2, seconds: 2 });
  expect(report.matches).toBe(4);
  expect(report.sockets).toBe(4);
  expect(report.pending).toBe(0);
  expect(report.dropped).toBe(0);
  expect(report.replay.samples).toBe(2);
  expect(report.delivery.samples).toBeGreaterThanOrEqual(200);
}, 15_000);

test("local mirror receives every edit before and after adding two managed clients", async () => {
  const [loaded, baseline] = await compareLocalDelivery(2, 1);
  expect(loaded.local.samples).toBe(50);
  expect(loaded.remote.samples).toBe(100);
  expect(baseline.local.samples).toBe(50);
  expect(baseline.remote.samples).toBe(0);
}, 15_000);
