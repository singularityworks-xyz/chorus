import { createHash, createHmac, randomBytes } from "node:crypto";
import { MAX_PAIRED_DEVICES } from "@chorus/contracts";
import { z } from "zod";
import { newDeviceId } from "./device";
import type { AtomicTicketStore } from "./ticket";

const SESSION_PREFIX = "sessions:v2:";
const DEVICE_PREFIX = "devices:v2:";
const PAIRING_RECEIPT_PREFIX = "pairing-sessions:v1:";
const SESSION_SHAPE = /^[a-f0-9]{64}$/;
const DEVICE_SHAPE = /^[a-f0-9]{32}$/;
const sessionSchema = z.strictObject({
  deviceId: z.string().regex(DEVICE_SHAPE),
  expiresAt: z.number().int().positive(),
});
const pairingInputSchema = z.strictObject({
  browserAttempt: z.string().regex(/^[a-f0-9]{64}$/),
  intentId: z.uuid(),
});
const pairingIssuanceSchema = pairingInputSchema.extend({
  expiresAt: z.number().int().positive(),
  label: z.string().max(80).optional(),
});
const deviceSchema = z.strictObject({
  createdAt: z.number().int().nonnegative(),
  deviceId: z.string().regex(DEVICE_SHAPE),
  label: z.string().max(80),
  expiresAt: z.number().int().positive(),
  revokedAt: z.number().int().nonnegative().nullable(),
});
const pairingReceiptSchema = z.strictObject({
  browserAttemptDigest: z.string().regex(/^[a-f0-9]{64}$/),
  deviceId: z.string().regex(DEVICE_SHAPE),
  expiresAt: z.number().int().positive(),
});

export class PairingSessionConflictError extends Error {
  constructor() {
    super("This pairing attempt is no longer available.");
    this.name = "PairingSessionConflictError";
  }
}

export class DeviceLimitError extends Error {
  constructor() {
    super("Disconnect a paired device before connecting another.");
    this.name = "DeviceLimitError";
  }
}

export class SessionRegistry {
  readonly #store: AtomicTicketStore;
  readonly #now: () => number;
  readonly #sessionPrefix: string;
  readonly #devicePrefix: string;
  readonly #pairingReceiptPrefix: string;
  readonly #signingSecret: string;

  constructor(store: AtomicTicketStore, signingSecret: string, now = Date.now) {
    this.#store = store;
    this.#now = now;
    this.#signingSecret = signingSecret;
    const scope = createHmac("sha256", signingSecret)
      .update("chorus-session-registry:v2")
      .digest("hex");
    this.#sessionPrefix = `${SESSION_PREFIX}${scope}:`;
    this.#devicePrefix = `${DEVICE_PREFIX}${scope}:`;
    this.#pairingReceiptPrefix = `${PAIRING_RECEIPT_PREFIX}${scope}:`;
  }

  issue(expiresAt: number, label = "Browser") {
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= this.#now()) {
      throw new Error("session expiry must be in the future");
    }
    return this.#store.transaction(() => {
      this.prune();
      this.#assertDeviceCapacity();
      const credential = randomBytes(32).toString("hex");
      const deviceId = newDeviceId();
      this.#saveSession(credential, deviceId, expiresAt, label);
      return { credential, deviceId, expiresAt };
    });
  }

  issuePairingSession(input: {
    browserAttempt: string;
    expiresAt: number;
    intentId: string;
    label?: string;
  }) {
    const pairing = pairingIssuanceSchema.parse(input);
    if (pairing.expiresAt <= this.#now()) {
      throw new Error("session expiry must be in the future");
    }

    const identity = this.#pairingIdentity(pairing);
    const receiptKey = `${this.#pairingReceiptPrefix}${pairing.intentId}`;

    return this.#store.transaction(() => {
      this.prune();
      const existingRaw = this.#store.getMeta(receiptKey);
      if (existingRaw) {
        const receipt = pairingReceiptSchema.parse(JSON.parse(existingRaw));
        if (
          receipt.expiresAt <= this.#now() ||
          receipt.browserAttemptDigest !== identity.browserAttemptDigest ||
          !this.deviceAllowed(receipt.deviceId) ||
          !this.verify(identity.credential)
        ) {
          throw new PairingSessionConflictError();
        }
        return {
          credential: identity.credential,
          deviceId: receipt.deviceId,
          expiresAt: receipt.expiresAt,
        };
      }

      this.#assertDeviceCapacity();
      this.#saveSession(
        identity.credential,
        identity.deviceId,
        pairing.expiresAt,
        pairing.label ?? "Remote browser"
      );
      this.#store.setMeta(
        receiptKey,
        JSON.stringify({
          browserAttemptDigest: identity.browserAttemptDigest,
          deviceId: identity.deviceId,
          expiresAt: pairing.expiresAt,
        })
      );
      return {
        credential: identity.credential,
        deviceId: identity.deviceId,
        expiresAt: pairing.expiresAt,
      };
    });
  }

  pairingDeviceId(input: { browserAttempt: string; intentId: string }): string {
    return this.#pairingIdentity(pairingInputSchema.parse(input)).deviceId;
  }

  verify(credential: string) {
    if (!SESSION_SHAPE.test(credential)) {
      return null;
    }
    const raw = this.#store.getMeta(this.#sessionKey(credential));
    if (!raw) {
      return null;
    }
    try {
      const session = sessionSchema.parse(JSON.parse(raw));
      return session.expiresAt > this.#now() &&
        this.deviceAllowed(session.deviceId)
        ? session
        : null;
    } catch {
      return null;
    }
  }

  deviceAllowed(deviceId: string): boolean {
    if (!DEVICE_SHAPE.test(deviceId)) {
      return false;
    }
    const raw = this.#store.getMeta(`${this.#devicePrefix}${deviceId}`);
    if (!raw) {
      return false;
    }
    try {
      const device = deviceSchema.parse(JSON.parse(raw));
      return device.revokedAt === null && device.expiresAt > this.#now();
    } catch {
      return false;
    }
  }

  list(): z.infer<typeof deviceSchema>[] {
    return this.#store
      .entriesWithPrefix(this.#devicePrefix)
      .map(([, raw]) => deviceSchema.parse(JSON.parse(raw)))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  revokeDevice(deviceId: string): boolean {
    if (!DEVICE_SHAPE.test(deviceId)) {
      return false;
    }
    const raw = this.#store.getMeta(`${this.#devicePrefix}${deviceId}`);
    if (!raw) {
      return false;
    }
    const device = deviceSchema.parse(JSON.parse(raw));
    this.#store.setMeta(
      `${this.#devicePrefix}${deviceId}`,
      JSON.stringify({ ...device, revokedAt: this.#now() })
    );
    for (const [key, sessionRaw] of this.#store.entriesWithPrefix(
      this.#sessionPrefix
    )) {
      const session = sessionSchema.parse(JSON.parse(sessionRaw));
      if (session.deviceId === deviceId) {
        this.#store.deleteMeta(key);
      }
    }
    return true;
  }

  revokePairingSessions(): void {
    this.#store.transaction(() => {
      for (const [, raw] of this.#store.entriesWithPrefix(
        this.#pairingReceiptPrefix
      )) {
        const receipt = pairingReceiptSchema.parse(JSON.parse(raw));
        this.revokeDevice(receipt.deviceId);
      }
    });
  }

  prune(): void {
    const active = new Set<string>();
    for (const [key, raw] of this.#store.entriesWithPrefix(SESSION_PREFIX)) {
      const session = sessionSchema.parse(JSON.parse(raw));
      if (session.expiresAt <= this.#now()) {
        this.#store.deleteMeta(key);
      } else {
        active.add(session.deviceId);
      }
    }
    for (const [key, raw] of this.#store.entriesWithPrefix(DEVICE_PREFIX)) {
      const device = deviceSchema.parse(JSON.parse(raw));
      if (!active.has(device.deviceId)) {
        this.#store.deleteMeta(key);
      }
    }
    for (const [key, raw] of this.#store.entriesWithPrefix(
      this.#pairingReceiptPrefix
    )) {
      const receipt = pairingReceiptSchema.parse(JSON.parse(raw));
      if (receipt.expiresAt <= this.#now()) {
        this.#store.deleteMeta(key);
      }
    }
  }

  #assertDeviceCapacity(): void {
    if (
      this.list().filter((device) => device.revokedAt === null).length >=
      MAX_PAIRED_DEVICES
    ) {
      throw new DeviceLimitError();
    }
  }

  #saveSession(
    credential: string,
    deviceId: string,
    expiresAt: number,
    label: string
  ): void {
    this.#store.setMeta(
      `${this.#devicePrefix}${deviceId}`,
      JSON.stringify({
        deviceId,
        label: label.slice(0, 80),
        createdAt: this.#now(),
        expiresAt,
        revokedAt: null,
      })
    );
    this.#store.setMeta(
      this.#sessionKey(credential),
      JSON.stringify({ deviceId, expiresAt })
    );
  }

  #pairingIdentity(input: z.infer<typeof pairingInputSchema>) {
    const browserAttemptDigest = createHmac("sha256", this.#signingSecret)
      .update("chorus-pairing-attempt:v1\0")
      .update(input.browserAttempt)
      .digest("hex");
    const scope = `${input.intentId}\0${browserAttemptDigest}`;
    return {
      browserAttemptDigest,
      credential: createHmac("sha256", this.#signingSecret)
        .update("chorus-pairing-session:v1\0")
        .update(scope)
        .digest("hex"),
      deviceId: createHmac("sha256", this.#signingSecret)
        .update("chorus-pairing-device:v1\0")
        .update(scope)
        .digest("hex")
        .slice(0, 32),
    };
  }

  #sessionKey(value: string): string {
    return (
      this.#sessionPrefix + createHash("sha256").update(value).digest("hex")
    );
  }
}
