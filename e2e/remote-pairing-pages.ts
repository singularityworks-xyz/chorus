// Playwright runs on Node. Render the Bun-only pages and their CSP together,
// without shipping duplicate copies of the scripts under test.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderPortal } from "../apps/relay/src/portal/handler";
import { testConfig } from "../apps/relay/src/testing/config";
import { SessionRegistry } from "../apps/serve/src/auth/session-registry";
import { createHostPairingRoutes } from "../apps/serve/src/hosting/pairing-routes";
import { WorkspaceStore } from "../apps/serve/src/workspace/store";

async function documentResponse(response: Response) {
  if (!response.ok) {
    throw new Error("Pairing document failed to render");
  }
  return {
    body: await response.text(),
    headers: Object.fromEntries(response.headers),
  };
}
const config = testConfig();
const bundle = await Bun.build({
  entrypoints: ["apps/relay/src/portal/client.ts"],
  target: "browser",
});
if (!bundle.success) {
  throw new AggregateError(bundle.logs, "Could not bundle relay portal");
}
const root = mkdtempSync(join(tmpdir(), "chorus-portal-"));
const store = new WorkspaceStore(root);
try {
  const token = crypto.randomUUID();
  const route = createHostPairingRoutes({
    token,
    registry: new SessionRegistry(store.meta, token),
    remote: {
      accountOrigin: config.accountOrigin,
      acceptsPairingRequest: () => true,
      verifyPairingHandoff: () =>
        Promise.reject(new Error("Unexpected verify")),
      completePairingHandoff: () =>
        Promise.reject(new Error("Unexpected complete")),
    },
  });
  const handoff = await route.handle(
    new Request("https://h-chorus.hosts.example.net/auth/pairing")
  );
  process.stdout.write(
    JSON.stringify({
      portal: await bundle.outputs[0].text(),
      account: await documentResponse(await renderPortal(config)),
      pair: await documentResponse(await renderPortal(config, "pair")),
      signIn: await documentResponse(
        await renderPortal(config, "pair-sign-in")
      ),
      handoff: await documentResponse(handoff),
    })
  );
} finally {
  await store.close();
  rmSync(root, { recursive: true, force: true });
}
