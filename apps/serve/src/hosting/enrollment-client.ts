import {
  hostPairingDisplaySchema,
  type RelayOperatorConfig,
  relayEnrollmentChallengeSchema,
  relayEnrollmentPollResponseSchema,
  relayHostPairingCompleteResultSchema,
  relayHostPairingCompleteSchema,
  relayHostPairingHandoffResultSchema,
  relayHostPairingHandoffSchema,
  relayHostPairingIntentResultSchema,
  relayOperatorConfigSchema,
  validateRelayConnection,
} from "@chorus/contracts";
import { z } from "zod";
import { publicKeyHash } from "./signatures";
import type { HostVault } from "./vault";

export class RemoteConnectionError extends Error {
  readonly code:
    | "relay_unreachable"
    | "relay_rejected"
    | "enrollment_expired"
    | "host_revoked";
  constructor(code: RemoteConnectionError["code"]) {
    super(code);
    this.name = "RemoteConnectionError";
    this.code = code;
  }
}

export class HostEnrollmentClient {
  readonly #operator: RelayOperatorConfig;
  readonly #vault: HostVault;
  readonly #signal: AbortSignal | undefined;
  readonly #originPort: number;

  constructor(
    operator: RelayOperatorConfig,
    vault: HostVault,
    signal?: AbortSignal,
    originPort = 2080
  ) {
    this.#operator = relayOperatorConfigSchema.parse(operator);
    this.#vault = vault;
    this.#signal = signal;
    this.#originPort = z.number().int().min(1).max(65_535).parse(originPort);
  }

  challenge() {
    const current = this.#vault.enrollment();
    return current && current.expiresAt > Date.now()
      ? this.#publicChallenge(current)
      : null;
  }

  pairing() {
    const current = this.#vault.pairingIntent();
    return current?.confirmed && current.expiresAt > Date.now()
      ? this.#pairingDisplay(current)
      : null;
  }

  async begin(label: string) {
    const existing = this.#vault.enrollment();
    if (existing) {
      if (existing.expiresAt <= Date.now()) {
        throw new RemoteConnectionError("relay_rejected");
      }
      return this.#publicChallenge(existing);
    }
    const payload = {
      ...this.#vault.identity(),
      label: z.string().trim().min(1).max(80).parse(label),
      originPort: this.#originPort,
    };
    const challenge = relayEnrollmentChallengeSchema.parse(
      await this.#post("/v1/enrollments", payload)
    );
    if (
      challenge.verificationUrl !==
        `${this.#operator.accountOrigin}/enroll/${challenge.enrollmentId}` ||
      challenge.expiresAt <= Date.now() ||
      challenge.expiresAt > Date.now() + 360_000
    ) {
      throw new RemoteConnectionError("relay_rejected");
    }
    this.#vault.saveEnrollment(challenge);
    return this.#publicChallenge(challenge);
  }

  async poll(): Promise<"pending" | "approved" | "complete"> {
    const challenge = this.#vault.enrollment();
    if (!challenge) {
      throw new RemoteConnectionError("enrollment_expired");
    }
    const request = {
      enrollmentId: challenge.enrollmentId,
      pollSecret: challenge.pollSecret,
    };
    const result = relayEnrollmentPollResponseSchema.parse(
      await this.#post("/v1/enrollments/poll", request).catch(
        (error: unknown) => {
          if (
            error instanceof RemoteConnectionError &&
            error.code === "enrollment_expired"
          ) {
            this.#vault.clearEnrollment();
          }
          throw error;
        }
      )
    );
    if (result.status === "failed") {
      this.#vault.clearEnrollment();
      throw new RemoteConnectionError("relay_rejected");
    }
    if (result.status === "pending") {
      return "pending";
    }
    if (result.status === "complete") {
      if (!this.#vault.connection()) {
        throw new RemoteConnectionError("relay_rejected");
      }
      this.#vault.clearEnrollment();
      return "complete";
    }
    const connection = validateRelayConnection(
      result.connection,
      this.#operator,
      this.#vault.identity().hostId
    );

    this.#vault.saveConnection(connection);
    try {
      const ack = relayEnrollmentPollResponseSchema.parse(
        await this.#post("/v1/enrollments/ack", request)
      );
      if (ack.status === "complete") {
        this.#vault.clearEnrollment();
      }
    } catch {
      // Acknowledgement can be retried; the protected credential is durable.
    }
    return "approved";
  }

  async beginPairing(replace = false) {
    let intent = this.#vault.pairingIntent();
    if (
      !intent ||
      intent.expiresAt <= Date.now() ||
      (replace && intent.confirmed)
    ) {
      intent = this.#vault.createPairingIntent();
    }
    if (intent.confirmed) {
      return this.#pairingDisplay(intent);
    }
    const payload = {
      intentId: intent.intentId,
      manualCode: intent.manualCode,
      qrSecret: intent.qrSecret,
    };
    const result = relayHostPairingIntentResultSchema.parse(
      await this.#hostPost("/v1/hosts/pairing", payload)
    );
    if (
      result.expiresAt <= Date.now() ||
      result.expiresAt > Date.now() + 300_000
    ) {
      throw new RemoteConnectionError("relay_rejected");
    }
    intent = { ...intent, confirmed: true, expiresAt: result.expiresAt };
    this.#vault.savePairingIntent(intent);
    return this.#pairingDisplay(intent);
  }

  #requireCurrentIntent(intentId: string) {
    const intent = this.#vault.pairingIntent();
    if (!intent?.confirmed || intent.intentId !== intentId) {
      throw new RemoteConnectionError("relay_rejected");
    }
  }

  async verifyPairingHandoff(input: unknown) {
    const request = relayHostPairingHandoffSchema.parse(input);
    const result = relayHostPairingHandoffResultSchema.parse(
      await this.#hostPost("/v1/hosts/pairing/verify", request)
    );
    if (result.intentId !== request.intentId) {
      throw new RemoteConnectionError("relay_rejected");
    }
    // A pause can clear the local code while the relay is unreachable. Only
    // completed receipts may be retried without a matching active intent.
    if (!result.complete) {
      this.#requireCurrentIntent(request.intentId);
      if (result.expiresAt <= Date.now()) {
        throw new RemoteConnectionError("relay_rejected");
      }
    }
    return result;
  }

  async completePairingHandoff(
    input: unknown,
    retryCompleted: boolean
  ): Promise<void> {
    const request = relayHostPairingCompleteSchema.parse(input);
    if (!retryCompleted) {
      this.#requireCurrentIntent(request.intentId);
    }
    relayHostPairingCompleteResultSchema.parse(
      await this.#hostPost("/v1/hosts/pairing/complete", request)
    );
    if (this.#vault.pairingIntent()?.intentId === request.intentId) {
      this.#vault.clearPairingIntent();
    }
  }

  async reportPresence(ready: boolean, paused = false): Promise<void> {
    z.strictObject({ accepted: z.literal(true) }).parse(
      await this.#hostPost("/v1/hosts/presence", { ready, paused })
    );
  }

  #pairingDisplay(intent: NonNullable<ReturnType<HostVault["pairingIntent"]>>) {
    return hostPairingDisplaySchema.parse({
      expiresAt: intent.expiresAt,
      manualCode: intent.manualCode,
      qrUrl: `${this.#operator.accountOrigin}/pair#${intent.qrSecret}`,
    });
  }

  #hostPost(path: string, payload: unknown): Promise<unknown> {
    return this.#post(path, this.#vault.signRelayProof("POST", path, payload));
  }

  async #post(path: string, payload: unknown): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(`${this.#operator.accountOrigin}${path}`, {
        method: "POST",
        body: JSON.stringify(payload),
        headers: { "content-type": "application/json" },
        signal: this.#signal
          ? AbortSignal.any([this.#signal, AbortSignal.timeout(10_000)])
          : AbortSignal.timeout(10_000),
        redirect: "error",
        cache: "no-store",
      });
    } catch {
      throw new RemoteConnectionError("relay_unreachable");
    }
    if (!response.ok) {
      const rejection = z
        .object({ code: z.string() })
        .safeParse(await response.json().catch(() => null));
      if (
        path === "/v1/enrollments/poll" &&
        rejection.success &&
        rejection.data.code === "invalid_enrollment"
      ) {
        throw new RemoteConnectionError("enrollment_expired");
      }
      if (path === "/v1/hosts/presence" && response.status === 404) {
        this.#vault.clearPairingIntent();
        throw new RemoteConnectionError("host_revoked");
      }
      throw new RemoteConnectionError("relay_rejected");
    }
    return response.json();
  }

  #publicChallenge(challenge: z.infer<typeof relayEnrollmentChallengeSchema>) {
    return {
      expiresAt: challenge.expiresAt,
      verificationUrl: challenge.verificationUrl,
      hostId: this.#vault.identity().hostId,
      keyFingerprint: publicKeyHash(this.#vault.identity().publicKey),
    };
  }
}
