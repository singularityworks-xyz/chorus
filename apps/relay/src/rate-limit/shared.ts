import { createHmac } from "node:crypto";
import type {
  RelayRateBucketStore,
  RelayRateDecision,
  RelayRatePolicy,
} from "./policies";

export class SharedRelayRateLimiter {
  readonly #pending = new Map<string, Promise<RelayRateDecision>>();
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
    // Allow one in-flight spend per policy and principal on this worker.
    // Each grant spends a real token. A denial covers only the waiting burst.
    const previous = this.#pending.get(key);
    const spend = () => this.#store.consume(key, policy);
    const decision = previous
      ? previous.then((prior) => (prior.allowed ? spend() : prior))
      : spend();
    const pending = decision.finally(() => {
      if (this.#pending.get(key) === pending) {
        this.#pending.delete(key);
      }
    });
    this.#pending.set(key, pending);
    return pending;
  }
}
