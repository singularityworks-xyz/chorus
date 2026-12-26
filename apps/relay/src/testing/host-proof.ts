import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { hostPublicKeySchema, relayHostProofMessage } from "@chorus/contracts";

export function createSignedHost() {
  const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const publicKey = hostPublicKeySchema.parse(
    keys.publicKey.export({ format: "jwk" })
  );
  const hostId = crypto.randomUUID();
  const hostRequest = (path: string, payload: unknown) => {
    const unsigned = {
      hostId,
      nonce: randomBytes(16).toString("hex"),
      payload: JSON.stringify(payload),
      timestamp: Date.now(),
    };
    const signature = sign(
      "sha256",
      Buffer.from(relayHostProofMessage(unsigned, "POST", path)),
      { dsaEncoding: "ieee-p1363", key: keys.privateKey }
    ).toString("base64url");
    return { ...unsigned, signature };
  };
  return { hostId, publicKey, hostRequest };
}
