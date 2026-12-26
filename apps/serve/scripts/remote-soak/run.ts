import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { type Host, startHost } from "./host";
import { assessSoak, Latencies } from "./metrics";

const profile = z.object({
  hosts: z.coerce.number().int().min(1).max(100),
  seconds: z.coerce.number().int().min(2).max(3600),
});

async function reconnect(hosts: Host[], burst: number) {
  const width = Math.min(20, hosts.length);
  const group = Array.from({ length: width }, (_, index) => {
    const host = hosts[(burst * width + index) % hosts.length];
    const client = host.clients[Math.floor((burst * width) / hosts.length) % 2];
    client.assertHealthy();
    client.disconnect();
    return { host, client };
  });
  await Promise.all(group.map(({ host }) => host.move()));
  await Promise.all(group.map(({ client }) => client.connect()));
}

function snapshot(hosts: Host[]) {
  let sockets = 0,
    matches = 0,
    dropped = 0,
    pending = 0;
  for (const host of hosts) {
    const stats = host.hub.stats();
    sockets += stats.clients;
    matches += host.matches();
    dropped += stats.droppedFrames;
    pending += stats.coalescerDepth;
  }
  return {
    sockets,
    matches,
    dropped,
    pending,
    rssBytes: process.memoryUsage().rss,
  };
}

async function exercise(
  hosts: Host[],
  durationMs: number,
  progress: (value: unknown) => void
) {
  const started = performance.now();
  const expectedSockets = hosts.length * 2;
  const bursts = Math.ceil(durationMs / 60_000);
  let burst = 0;
  const moves = durationMs / 20;
  for (let i = 0; i < moves; i++) {
    const scheduled = started + i * 20;
    const delay = scheduled - performance.now();
    if (delay > 0) {
      await Bun.sleep(Math.ceil(delay));
    }
    if (i === Math.floor(((burst + 0.5) * moves) / bursts)) {
      await reconnect(hosts, burst);
      burst++;
      const status = snapshot(hosts);
      progress({
        elapsedMs: Math.round(performance.now() - started),
        moves: i,
        burst,
        ...status,
      });
      if (status.sockets !== expectedSockets || status.dropped) {
        throw new Error("socket count or delivery failure");
      }
    }
    await hosts[Math.floor(i / 50) % hosts.length].move();
  }
  await Bun.sleep(
    Math.max(0, Math.ceil(started + durationMs - performance.now()))
  );
  const elapsedMs = performance.now() - started;
  const deadline = performance.now() + 5000;
  let status = snapshot(hosts);
  while (status.matches < expectedSockets && performance.now() < deadline) {
    await Bun.sleep(10);
    status = snapshot(hosts);
  }
  return {
    ...status,
    durationMs,
    elapsedMs,
    moves,
    expectedReplays: bursts * Math.min(hosts.length, 20),
    expectedSockets,
  };
}

export async function runSoak(
  options: z.input<typeof profile>,
  progress: (value: unknown) => void = () => undefined
) {
  const config = profile.parse(options);
  const root = mkdtempSync(join(tmpdir(), "chorus-remote-soak-"));
  const hosts: Host[] = [];
  const delivery = new Latencies(),
    replay = new Latencies();
  try {
    for (let i = 0; i < config.hosts; i++) {
      hosts.push(await startHost(join(root, String(i)), delivery, replay));
    }
    const baseline = snapshot(hosts);
    if (
      baseline.matches !== config.hosts * 2 ||
      baseline.sockets !== config.hosts * 2
    ) {
      throw new Error("initial snapshot mismatch");
    }
    const result = await exercise(hosts, config.seconds * 1000, progress);
    const summary = {
      ...result,
      delivery: delivery.summary(),
      replay: replay.summary(),
    };
    return {
      profile: config,
      baseline,
      ...summary,
      failures: assessSoak(summary),
    };
  } finally {
    await Promise.all(hosts.map((host) => host.close()));
    rmSync(root, { force: true, recursive: true });
  }
}

if (import.meta.main) {
  const [hosts = "100", seconds = "3600"] = process.argv.slice(2);
  console.log(
    JSON.stringify({
      startedAt: new Date().toISOString(),
      runtime: Bun.version,
      platform: process.platform,
      arch: process.arch,
    })
  );
  const report = await runSoak({ hosts, seconds }, (data) =>
    console.log(JSON.stringify(data))
  );
  console.log(JSON.stringify(report));
  if (report.failures.length) {
    process.exitCode = 1;
  }
}
