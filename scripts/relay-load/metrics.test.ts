import { expect, test } from "bun:test";
import { measure, summarize } from "./metrics";

test("keeps failures visible even when the successful requests meet the target", async () => {
  const run = await measure([
    () => Promise.resolve(),
    () => Promise.reject(new Error("lost")),
  ]);
  expect(summarize([run], 250)).toMatchObject({
    successful: 1,
    failed: 1,
    pass: false,
  });
  expect(summarize([], 250)).toMatchObject({
    successful: 0,
    p95Ms: null,
    pass: false,
  });
});

test("uses all samples and a strict p95 limit", () => {
  const rounds = [
    { samples: Array.from({ length: 19 }, () => 100), failed: 0 },
    { samples: [300], failed: 0 },
  ];
  expect(summarize(rounds, 100)).toMatchObject({
    successful: 20,
    p95Ms: 100,
    maxMs: 300,
    pass: false,
  });
  expect(summarize(rounds, 101).pass).toBe(true);
});
