import { createHmac } from "node:crypto";
import type {
  RelayRateBucketStore,
  RelayRateDecision,
  RelayRatePolicy,
} from "./policies";

export class SharedRelayRateLimiter {
  readonly #store: RelayRateBucketStore;
  readonly #secret: string;

  constructor(store: RelayRateBucketStore, secret: string) {
    if (secret.length < 32) {
      throw new Error("shared rate limit secret is too short");
    }
    this.#store = store;
    this.#secret = secret;
  }

  consume(
    policy: RelayRatePolicy,
    principal: string
  ): Promise<RelayRateDecision> {
    if (!principal || principal.length > 512) {
      throw new Error("invalid rate limit principal");
    }
    const key = createHmac("sha256", this.#secret)
      .update(policy.name)
      .update("\0")
      .update(principal)
      .digest("hex");
    return this.#store.consume(key, policy);
  }
}
