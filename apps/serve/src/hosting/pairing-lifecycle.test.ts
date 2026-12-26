import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostEnrollmentClient } from "./enrollment-client";
import { HostVault } from "./vault";

describe("host pairing lifecycle", () => {
  let directory: string;
  let vault: HostVault;
  let client: HostEnrollmentClient;
  let relay: ReturnType<typeof mockRelay>;
  function mockRelay() {
    return spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("unexpected relay request")
    );
  }

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), "chorus-pairing-"));
    vault = await HostVault.open(directory);
    relay = mockRelay();
    client = new HostEnrollmentClient(
      {
        accountOrigin: "https://accounts.example.com",
        tunnelOrigin: "https://connect.example.com",
        hostsDomain: "hosts.example.net",
      },
      vault
    );
  });
  afterEach(() => {
    relay.mockRestore();
    vault.close();
    rmSync(directory, { recursive: true, force: true });
  });

  async function confirmedIntent() {
    relay.mockResolvedValueOnce(
      Response.json({ expiresAt: Date.now() + 60_000 })
    );
    await client.beginPairing();
    const intent = vault.pairingIntent();
    if (!intent) {
      throw new Error("missing pairing intent");
    }
    return intent;
  }

  test("a missed pause notification cannot revive an uncompleted handoff", async () => {
    const { intentId, expiresAt } = await confirmedIntent();
    const request = {
      intentId,
      handoff: "a".repeat(64),
      browserAttempt: "b".repeat(64),
    };
    const verified = { complete: false, intentId, expiresAt };
    relay.mockResolvedValueOnce(Response.json(verified));
    expect(await client.verifyPairingHandoff(request)).toEqual(verified);
    vault.clearPairingIntent();
    relay.mockResolvedValueOnce(Response.json(verified));
    await expect(client.verifyPairingHandoff(request)).rejects.toThrow(
      "relay_rejected"
    );
  });

  test("a pause between verification and completion stops an unfinished pairing", async () => {
    const { intentId, expiresAt } = await confirmedIntent();
    const request = {
      intentId,
      handoff: "a".repeat(64),
      browserAttempt: "b".repeat(64),
    };
    relay.mockResolvedValueOnce(
      Response.json({ intentId, expiresAt, complete: false })
    );
    const verified = await client.verifyPairingHandoff(request);
    vault.clearPairingIntent();
    relay.mockResolvedValueOnce(Response.json({ complete: true }));
    await expect(
      client.completePairingHandoff(
        { ...request, deviceId: "c".repeat(32) },
        verified.complete
      )
    ).rejects.toThrow("relay_rejected");
    expect(relay).toHaveBeenCalledTimes(2);
  });

  test("receipts for completed attempts survive a newer pairing intent", async () => {
    const intent = await confirmedIntent();
    const receipt = {
      complete: true,
      intentId: crypto.randomUUID(),
      expiresAt: Date.now() - 1,
    };
    relay.mockResolvedValueOnce(Response.json(receipt));
    const handoff = {
      intentId: receipt.intentId,
      handoff: "a".repeat(64),
      browserAttempt: "b".repeat(64),
    };
    const verified = await client.verifyPairingHandoff(handoff);
    expect(verified).toEqual(receipt);
    relay.mockResolvedValueOnce(Response.json({ complete: true }));
    await client.completePairingHandoff(
      { ...handoff, deviceId: "c".repeat(32) },
      verified.complete
    );
    expect(vault.pairingIntent()).toEqual(intent);
  });

  test("revocation discards the old QR before re-enrollment", async () => {
    const original = await confirmedIntent();
    relay.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(client.reportPresence(true)).rejects.toThrow("relay_rejected");
    expect(vault.pairingIntent()).toEqual(original);
    relay.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await expect(client.reportPresence(true)).rejects.toThrow("host_revoked");
    expect(vault.pairingIntent()).toBeNull();
    expect(client.pairing()).toBeNull();
    expect((await confirmedIntent()).intentId).not.toBe(original.intentId);
  });
});
