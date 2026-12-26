import { z } from "zod";
import { hostIdSchema } from "../hosting/contracts";

const MANUAL_CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function compactManualCode(value: string): string {
  return value.replace(/[\s-]/g, "").toUpperCase();
}

export const relayPairingManualCodeSchema = z
  .string()
  .transform(compactManualCode)
  .pipe(
    z
      .string()
      .regex(
        /^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{8}$/,
        "Enter the eight-character Chorus pairing code"
      )
  )
  .transform((value) => `${value.slice(0, 4)}-${value.slice(4)}`);

export function normalizeRelayPairingManualCode(value: string): string {
  return relayPairingManualCodeSchema.parse(value).replace("-", "");
}

export function createRelayPairingManualCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(5));
  let value = 0n;
  for (const byte of bytes) {
    value = value * 256n + BigInt(byte);
  }
  let compact = "";
  for (let index = 0; index < 8; index += 1) {
    compact = MANUAL_CODE_ALPHABET[Number(value % 32n)] + compact;
    value /= 32n;
  }
  return relayPairingManualCodeSchema.parse(compact);
}

export const relayPairingSecretSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const relayPairingIntentPayloadSchema = z.strictObject({
  intentId: z.uuid(),
  manualCode: relayPairingManualCodeSchema,
  qrSecret: relayPairingSecretSchema,
});

export const relayPairingContinuationInputSchema = z.discriminatedUnion(
  "method",
  [
    z.strictObject({
      method: z.literal("manual"),
      code: relayPairingManualCodeSchema,
    }),
    z.strictObject({
      method: z.literal("qr"),
      secret: relayPairingSecretSchema,
    }),
  ]
);

export const relayPairingContinuationSchema = z.strictObject({
  continuation: z.string().regex(/^[a-f0-9]{64}$/),
  expiresAt: z.number().int().positive(),
});

export const relayPairingClaimRequestSchema = z.strictObject({
  continuation: z.string().regex(/^[a-f0-9]{64}$/),
});

export const relayPairingClaimResponseSchema = z.strictObject({
  complete: z.boolean(),
  expiresAt: z.number().int().positive(),
  handoff: z.string().regex(/^[a-f0-9]{64}$/),
  handoffUrl: z
    .url()
    .refine(
      (value) => URL.canParse(value) && new URL(value).protocol === "https:"
    ),
  hostId: hostIdSchema,
  intentId: z.uuid(),
  label: z.string().min(1).max(80),
});

export const relayHostPairingIntentResultSchema = z.strictObject({
  expiresAt: z.number().int().positive(),
});

export const hostPairingRedeemRequestSchema = z.strictObject({
  handoff: z.string().regex(/^[a-f0-9]{64}$/),
  intentId: z.uuid(),
});

export const relayHostProofRequestSchema = z.strictObject({
  hostId: hostIdSchema,
  nonce: z.string().regex(/^[a-f0-9]{32}$/),
  payload: z.string().min(2).max(4096),
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
  timestamp: z.number().int().positive(),
});

export type RelayHostProofRequest = z.infer<typeof relayHostProofRequestSchema>;

export function relayHostProofMessage(
  input: Pick<
    RelayHostProofRequest,
    "hostId" | "nonce" | "payload" | "timestamp"
  >,
  method: string,
  path: string
): string {
  return JSON.stringify([
    "chorus:relay-host-proof:v1",
    input.hostId,
    method.toUpperCase(),
    path,
    input.timestamp,
    input.nonce,
    input.payload,
  ]);
}

export const relayHostPairingHandoffSchema = z.strictObject({
  browserAttempt: z.string().regex(/^[a-f0-9]{64}$/),
  handoff: z.string().regex(/^[a-f0-9]{64}$/),
  intentId: z.uuid(),
});

export const relayHostPairingHandoffResultSchema = z.strictObject({
  complete: z.boolean(),
  expiresAt: z.number().int().positive(),
  intentId: z.uuid(),
});

export const relayHostPairingCompleteSchema =
  relayHostPairingHandoffSchema.extend({
    deviceId: z.string().regex(/^[a-f0-9]{32}$/),
  });

export const relayHostPairingCompleteResultSchema = z.strictObject({
  complete: z.literal(true),
});
