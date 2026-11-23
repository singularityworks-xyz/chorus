import { describe, expect, test } from "bun:test";
import type {
  RelayRateBucketStore,
  RelayRateDecision,
  RelayRatePolicy,
} from "./policies";
import { RELAY_RATE_POLICIES } from "./policies";
import { SharedRelayRateLimiter } from "./shared";

const HASH_PATTERN = /^[a-f0-9]{64}$/;

describe("shared relay rate limits", () => {
  test("hashes principals and keeps account budgets separate", async () => {
    const keys: string[] = [];
    const store: RelayRateBucketStore = {
      consume(
        key: string,
        _policy: RelayRatePolicy
      ): Promise<RelayRateDecision> {
        keys.push(key);
        return Promise.resolve({ allowed: true, retryAfterSeconds: 0 });
      },
    };
    const limiter = new SharedRelayRateLimiter(store, "s".repeat(32));

    await limiter.consume(RELAY_RATE_POLICIES.hostDirectoryAccount, "owner-a");
    await limiter.consume(RELAY_RATE_POLICIES.hostDirectoryAccount, "owner-a");
    await limiter.consume(RELAY_RATE_POLICIES.hostDirectoryAccount, "owner-b");

    expect(keys[0]).toMatch(HASH_PATTERN);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[0]).not.toBe(keys[2]);
    expect(keys.join(" ")).not.toContain("owner-a");
  });

  test("uses burst-friendly limits sized for normal enrollment and viewing", () => {
    expect(RELAY_RATE_POLICIES).toMatchObject({
      enrollmentHost: { capacity: 3, refillIntervalMs: 300_000 },
      enrollmentSource: { capacity: 100, refillIntervalMs: 60_000 },
      hostApprovalAccount: { capacity: 3, refillIntervalMs: 900_000 },
      hostDirectoryAccount: { capacity: 10, refillIntervalMs: 20_000 },
      hostRemovalAccount: { capacity: 5, refillIntervalMs: 15_000 },
      providerApi: { capacity: 5, refillIntervalMs: 2500 },
    });
  });

  test("rejects invalid identities and missing secrets at the boundary", () => {
    const store: RelayRateBucketStore = {
      consume(
        _key: string,
        _policy: RelayRatePolicy
      ): Promise<RelayRateDecision> {
        return Promise.resolve({ allowed: true, retryAfterSeconds: 0 });
      },
    };
    expect(() => new SharedRelayRateLimiter(store, "short")).toThrow();
    const limiter = new SharedRelayRateLimiter(store, "s".repeat(32));
    expect(() =>
      limiter.consume(RELAY_RATE_POLICIES.hostDirectoryAccount, "")
    ).toThrow("invalid rate limit principal");
  });
});
