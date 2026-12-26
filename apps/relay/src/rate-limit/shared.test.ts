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

test("a burst shares denials but never grants or unrelated account work", async () => {
  const first = Promise.withResolvers<RelayRateDecision>();
  const allowed = { allowed: true, retryAfterSeconds: 0 };
  const denied = { allowed: false, retryAfterSeconds: 50 };
  const calls: string[] = [];
  let exhausted = true;
  const limiter = new SharedRelayRateLimiter(
    {
      consume(key) {
        calls.push(key);
        if (calls.length === 1) {
          return first.promise;
        }
        return Promise.resolve(
          key === calls[0] && exhausted ? denied : allowed
        );
      },
    },
    "s".repeat(32)
  );
  const policy = RELAY_RATE_POLICIES.pairingClaimAccount;
  const burst = Array.from({ length: 100 }, () =>
    limiter.consume(policy, "busy")
  );
  expect(await limiter.consume(policy, "other")).toEqual(allowed);
  expect(calls).toHaveLength(2);
  first.resolve(allowed);
  const results = await Promise.all(burst);
  expect(results[0]).toEqual(allowed);
  expect(results.slice(1)).toEqual(new Array(99).fill(denied));
  expect(calls).toHaveLength(3);
  exhausted = false;
  expect(await limiter.consume(policy, "busy")).toEqual(allowed);
  expect(calls).toHaveLength(4);
});

test("a failed budget check does not poison the next request", async () => {
  let failed = false;
  const limiter = new SharedRelayRateLimiter(
    {
      consume() {
        if (!failed) {
          failed = true;
          return Promise.reject(new Error("database unavailable"));
        }
        return Promise.resolve({ allowed: true, retryAfterSeconds: 0 });
      },
    },
    "s".repeat(32)
  );
  const check = () =>
    limiter.consume(RELAY_RATE_POLICIES.pairingClaimAccount, "owner");
  await expect(check()).rejects.toThrow("database unavailable");
  expect((await check()).allowed).toBe(true);
});

test("a blocked policy cannot delay another policy for the same owner", async () => {
  const blocked = Promise.withResolvers<RelayRateDecision>();
  const limiter = new SharedRelayRateLimiter(
    {
      consume(_key, policy) {
        if (policy === RELAY_RATE_POLICIES.hostApprovalAccount) {
          return blocked.promise;
        }
        return Promise.resolve({ allowed: true, retryAfterSeconds: 0 });
      },
    },
    "s".repeat(32)
  );
  const approval = limiter.consume(
    RELAY_RATE_POLICIES.hostApprovalAccount,
    "owner"
  );
  const removal = await limiter.consume(
    RELAY_RATE_POLICIES.hostRemovalAccount,
    "owner"
  );
  expect(removal.allowed).toBe(true);
  blocked.resolve({ allowed: false, retryAfterSeconds: 300 });
  expect((await approval).allowed).toBe(false);
});
