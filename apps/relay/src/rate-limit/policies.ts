export interface RelayRatePolicy {
  capacity: number;
  name: string;
  refillIntervalMs: number;
}

export const RELAY_RATE_POLICIES = {
  enrollmentHost: {
    capacity: 3,
    name: "enrollment-host",
    refillIntervalMs: 5 * 60_000,
  },
  enrollmentSource: {
    capacity: 100,
    name: "enrollment-source",
    refillIntervalMs: 60_000,
  },
  hostApprovalAccount: {
    capacity: 3,
    name: "host-approval-account",
    refillIntervalMs: 15 * 60_000,
  },
  hostDirectoryAccount: {
    capacity: 10,
    name: "host-directory-account",
    refillIntervalMs: 20_000,
  },
  hostRemovalAccount: {
    capacity: 5,
    name: "host-removal-account",
    refillIntervalMs: 15_000,
  },
  providerApi: {
    capacity: 5,
    name: "cloudflare-api-account",
    refillIntervalMs: 2500,
  },
} as const satisfies Record<string, RelayRatePolicy>;

export interface RelayRateDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

export interface RelayRateBucketStore {
  consume(key: string, policy: RelayRatePolicy): Promise<RelayRateDecision>;
}
