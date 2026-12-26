import { describe, expect, test } from "bun:test";
import {
  createRelayPairingManualCode,
  normalizeRelayPairingManualCode,
  relayHostProofMessage,
  relayPairingManualCodeSchema,
  relayPairingSecretSchema,
} from "./pairing";

const MANUAL_CODE_PATTERN =
  /^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}-[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{4}$/;

describe("remote pairing contracts", () => {
  test("normalizes readable manual codes and rejects ambiguous characters", () => {
    expect(normalizeRelayPairingManualCode(" abcd - 2345 ")).toBe("ABCD2345");
    expect(relayPairingManualCodeSchema.parse("abcd2345")).toBe("ABCD-2345");
    expect(() => relayPairingManualCodeSchema.parse("ABCO-2345")).toThrow();
    expect(() => relayPairingManualCodeSchema.parse("ABCI-2345")).toThrow();
    expect(() => relayPairingManualCodeSchema.parse("ABC-2345")).toThrow();
  });

  test("generates eight unambiguous Base32 characters", () => {
    for (let index = 0; index < 100; index += 1) {
      expect(createRelayPairingManualCode()).toMatch(MANUAL_CODE_PATTERN);
    }
  });

  test("accepts only full-size URL-safe QR secrets", () => {
    expect(relayPairingSecretSchema.parse("a".repeat(43))).toBe("a".repeat(43));
    expect(() => relayPairingSecretSchema.parse("short")).toThrow();
    expect(() =>
      relayPairingSecretSchema.parse(`${"a".repeat(42)}/`)
    ).toThrow();
  });

  test("binds signed host proofs to the method, path, host, nonce, and payload", () => {
    const proof = {
      hostId: "11111111-1111-4111-8111-111111111111",
      nonce: "a".repeat(32),
      payload: '{"intentId":"example"}',
      timestamp: 1_800_000_000_000,
    };
    const message = relayHostProofMessage(proof, "POST", "/v1/hosts/pairing");
    expect(message).not.toBe(
      relayHostProofMessage(proof, "POST", "/v1/hosts/pairing/verify")
    );
    expect(message).not.toBe(
      relayHostProofMessage(
        { ...proof, nonce: "b".repeat(32) },
        "POST",
        "/v1/hosts/pairing"
      )
    );
  });
});
