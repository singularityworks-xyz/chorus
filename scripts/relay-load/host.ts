import { randomBytes } from "node:crypto";
import type { RelayPairing } from "../../apps/relay/src/pairing/service";
import { createSignedHost } from "../../apps/relay/src/testing/host-proof";
import { SessionRegistry } from "../../apps/serve/src/auth/session-registry";
import { createHostPairingRoutes } from "../../apps/serve/src/hosting/pairing-routes";
import { ChorusDatabase } from "../../apps/serve/src/workspace/db";
import {
  createRelayPairingManualCode,
  REMOTE_INGRESS_HEADER,
} from "../../packages/contracts/src";

export function createPairingHost(
  directory: string,
  pairing: RelayPairing,
  accountOrigin: string
) {
  const { hostId, hostRequest, publicKey } = createSignedHost();
  const database = new ChorusDatabase(directory);
  const token = crypto.randomUUID();
  const registry = new SessionRegistry(database, token);
  const app = createHostPairingRoutes({
    token,
    registry,
    remote: {
      accountOrigin,
      acceptsPairingRequest(request) {
        return request.headers.get("origin") === new URL(request.url).origin;
      },
      async completePairingHandoff(payload) {
        await pairing.completeHandoff(
          hostRequest("/v1/hosts/pairing/complete", payload)
        );
      },
      verifyPairingHandoff(payload) {
        return pairing.verifyHandoff(
          hostRequest("/v1/hosts/pairing/verify", payload)
        );
      },
    },
  });
  async function prepare(accountId: string, index: number) {
    const intentId = crypto.randomUUID();
    const qrSecret = randomBytes(32).toString("base64url");
    const manualCode = createRelayPairingManualCode();
    await pairing.createIntent(
      hostRequest("/v1/hosts/pairing", { intentId, qrSecret, manualCode })
    );
    const { continuation } = await pairing.createContinuation(
      index % 2 === 0
        ? { method: "manual", code: manualCode }
        : { method: "qr", secret: qrSecret },
      `source-${Math.floor(index / 10)}`
    );
    const cookie = `__Host-chorus_pair_attempt=${randomBytes(32).toString("hex")}`;
    return async () => {
      const claim = await pairing.claim({ continuation }, accountId);
      if (claim.hostId !== hostId || claim.intentId !== intentId) {
        throw new Error("wrong host");
      }
      const { origin } = new URL(claim.handoffUrl);
      const result = await app.handle(
        new Request(`${origin}/auth/pairing/redeem`, {
          method: "POST",
          headers: {
            cookie,
            origin,
            [REMOTE_INGRESS_HEADER]: "cloudflare",
            "content-type": "application/json",
          },
          body: JSON.stringify({ handoff: claim.handoff, intentId }),
        })
      );
      if (
        !(result.ok && result.headers.has("set-cookie")) ||
        registry.list().length !== 1
      ) {
        throw new Error("session issuance failed");
      }
    };
  }
  return { hostId, publicKey, prepare, close: () => database.close() };
}
