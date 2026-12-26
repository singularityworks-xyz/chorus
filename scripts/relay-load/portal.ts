import assert from "node:assert/strict";
import { type Browser, chromium, type Page } from "@playwright/test";
import { createRelayApp } from "../../apps/relay/src/app";
import { CloudflareProviderError } from "../../apps/relay/src/cloudflare/provider";
import { RelayEnrollment } from "../../apps/relay/src/enrollment/service";
import { createSignedHost } from "../../apps/relay/src/testing/host-proof";
import { createPostgresFixture } from "../../apps/relay/src/testing/postgres";

type Fixture = Awaited<ReturnType<typeof createPostgresFixture>>;
async function interceptPortal(
  page: Page,
  db: Fixture,
  enrollment: RelayEnrollment
) {
  const { registry, relay, managedConfig: config } = db;
  const app = createRelayApp({ registry, auth: relay, config, enrollment });
  const owner = await db.owner();
  const cookie = owner.headers.get("cookie");
  assert(cookie);
  await page.route("**/*", async (route) => {
    const source = route.request();
    if (new URL(source.url()).origin !== config.accountOrigin) {
      await route.abort();
      return;
    }
    const response = await app.handle(
      new Request(source.url(), {
        method: source.method(),
        headers: { ...source.headers(), cookie },
        body: source.postData(),
      })
    );
    await route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  return app;
}

async function check(
  browser: Browser,
  db: Fixture,
  width: number,
  fail: boolean
) {
  const { registry, relay, managedConfig: config } = db;
  const host = createSignedHost();
  const enrollment = new RelayEnrollment(registry, relay, config, {
    provision(input) {
      if (fail) {
        throw new CloudflareProviderError("conflict");
      }
      return Promise.resolve({
        ...input,
        tunnelId: crypto.randomUUID(),
        tunnelToken: crypto.randomUUID(),
      });
    },
    remove() {
      return Promise.resolve();
    },
  });
  const challenge = await enrollment.begin({
    hostId: host.hostId,
    publicKey: host.publicKey,
    label: "Test laptop",
  });
  const page = await browser.newPage({ viewport: { width, height: 880 } });
  page.setDefaultTimeout(10_000);
  const app = await interceptPortal(page, db, enrollment);
  try {
    await page.goto(challenge.verificationUrl);
    await page.getByRole("button", { name: "Approve connection" }).click();
    await page.getByText("setting up the tunnel").waitFor();
    const open = page.getByRole("link", { name: "Open Chorus" });
    assert.equal(await open.count(), 0);
    await page.reload();
    await page.getByText("setting up the tunnel").waitFor();
    assert.equal(
      await page.getByRole("button", { name: "Approve connection" }).count(),
      0
    );
    await enrollment.reconcileCloudflareProvisioning();
    if (fail) {
      await page.getByText("Tunnel setup failed").waitFor();
      assert.equal(await open.count(), 0);
      return;
    }
    const poll = {
      enrollmentId: challenge.enrollmentId,
      pollSecret: challenge.pollSecret,
    };
    assert.equal((await enrollment.poll(poll)).status, "approved");
    assert.equal((await enrollment.poll(poll, true)).status, "complete");
    await page.getByText("Setup finished").waitFor();
    await page.getByRole("button", { name: "Refresh" }).click();
    await page.getByText("Offline", { exact: true }).waitFor();
    assert.equal(await open.count(), 0);
    const presence = await app.handle(
      new Request(`${config.accountOrigin}/v1/hosts/presence`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          host.hostRequest("/v1/hosts/presence", { ready: true })
        ),
      })
    );
    assert.equal(presence.status, 200);
    await page.getByRole("button", { name: "Refresh" }).click();
    await open.waitFor();
    assert.equal(
      await open.getAttribute("href"),
      `https://h-${host.hostId.replaceAll("-", "")}.${config.hostsDomain}/`
    );
    const scrollWidth = await page.evaluate(
      "document.documentElement.scrollWidth"
    );
    assert(typeof scrollWidth === "number" && scrollWidth <= width);
  } finally {
    await page.close();
  }
}

const url = process.env.CHORUS_TEST_POSTGRES_URL;
assert(url, "A loopback test database is required");
const db = await createPostgresFixture(url);
try {
  const browser = await chromium.launch({ channel: "chromium" });
  try {
    for (const width of [390, 1440]) {
      await check(browser, db, width, false);
      await check(browser, db, width, true);
      console.log(
        "Enrollment, availability and failure states passed at width",
        width
      );
    }
  } finally {
    await browser.close();
  }
} finally {
  await db.close();
}
