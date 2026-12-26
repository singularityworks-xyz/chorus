export interface RelayRatePolicy {
  capacity: number;
  name: string;
  refillIntervalMs: number;
}

export const RELAY_RATE_POLICIES = {
  presenceHost: {
    capacity: 3,
    name: "cloudflare-presence-host",
    refillIntervalMs: 30_000,
  },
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
  pairingCreateHost: {
    capacity: 3,
    name: "pairing-create-host",
    refillIntervalMs: 5 * 60_000,
  },
  pairingCreateAccount: {
    capacity: 10,
    name: "pairing-create-account",
    refillIntervalMs: 60 * 60_000,
  },
  pairingContinuationSource: {
    capacity: 12,
    name: "pairing-continuation-source",
    refillIntervalMs: 60_000,
  },
  pairingClaimAccount: {
    capacity: 6,
    name: "pairing-claim-account",
    refillIntervalMs: 5 * 60_000,
  },
  pairingClaimIntent: {
    capacity: 4,
    name: "pairing-claim-intent",
    refillIntervalMs: 5 * 60_000,
  },
  pairingHandoffHost: {
    capacity: 30,
    name: "pairing-handoff-host",
    refillIntervalMs: 60_000,
  },
} as const satisfies Record<string, RelayRatePolicy>;

export interface RelayRateDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

export interface RelayRateBucketStore {
  consume(key: string, policy: RelayRatePolicy): Promise<RelayRateDecision>;
}
