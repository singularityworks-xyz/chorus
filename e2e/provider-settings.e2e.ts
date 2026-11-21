import type { OpencodeProviderStatus } from "@chorus/contracts";
import { expect } from "@playwright/test";
import { signIn, test } from "./workspace-fixture";

const PROVIDERS_ROUTE = /\/api\/providers(?:\?.*)?$/;
const OPENAI_ROW = /^OpenAI/;
const CLAUDE_ROW = /^Claude/;
const CUSTOM_ROW = /^Custom Provider/;

const providers: OpencodeProviderStatus[] = [
  {
    id: "openai",
    name: "OpenAI",
    connected: true,
    modelCount: 8,
    supportsApi: true,
    supportsApiKeySetup: true,
    supportsOauth: true,
  },
  {
    id: "anthropic",
    name: "Claude",
    connected: false,
    modelCount: 6,
    supportsApi: false,
    supportsApiKeySetup: true,
    supportsOauth: false,
  },
  {
    id: "custom",
    name: "Custom Provider",
    connected: false,
    modelCount: 3,
    supportsApi: true,
    supportsApiKeySetup: false,
    supportsOauth: false,
  },
];

test("searches providers and manages API keys from Settings", async ({
  page,
}) => {
  let configured = false;
  let revealRequests = 0;
  let configureRequests = 0;
  await page.route(PROVIDERS_ROUTE, (route) =>
    route.fulfill({
      json: {
        providers: providers.map((provider) => ({
          ...provider,
          connected:
            provider.connected || (provider.id === "anthropic" && configured),
        })),
      },
    })
  );
  await page.route("**/api/opencode/auth-credentials", (route) =>
    route.fulfill({
      json: { credentials: [{ id: "openai", type: "api" }] },
    })
  );
  await page.route("**/api/opencode/configured-providers", (route) =>
    route.fulfill({
      json: { providerIDs: configured ? ["anthropic", "openai"] : ["openai"] },
    })
  );
  await page.route("**/api/opencode/provider-api-key", (route) => {
    revealRequests += 1;
    expect(route.request().postDataJSON()).toEqual({ providerID: "openai" });
    return route.fulfill({
      json: { providerID: "openai", key: "fixture-saved-key" },
    });
  });
  await page.route("**/api/opencode/configure-provider-api-key", (route) => {
    configureRequests += 1;
    const payload: unknown = route.request().postDataJSON();
    if (configureRequests === 1) {
      expect(payload).toEqual({
        providerID: "anthropic",
        key: "rejected-fixture",
      });
      return route.fulfill({
        status: 422,
        json: { code: "provider_api_key_invalid" },
      });
    }
    expect(payload).toEqual({
      providerID: "anthropic",
      key: "accepted-fixture",
    });
    configured = true;
    return route.fulfill({
      json: { configured: true, providerIDs: ["anthropic", "openai"] },
    });
  });

  await signIn(page);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Provider settings" });
  const search = settings.getByRole("searchbox", { name: "Search providers" });
  const openAI = page.getByRole("button", { name: OPENAI_ROW });
  const claude = page.getByRole("button", { name: CLAUDE_ROW });

  await expect(openAI).toBeVisible();
  await search.fill("not-a-provider");
  await expect(page.getByText("No matching providers.")).toBeVisible();
  await search.fill("ANTHROPIC");
  await expect(openAI).toHaveCount(0);
  await search.press("Tab");
  await expect(claude).toBeFocused();
  await search.fill("claude");
  await expect(claude).toBeVisible();
  await search.fill("");

  await openAI.click();
  const saved = page.getByLabel("Saved API key", { exact: true });
  await expect(saved).toHaveAttribute("type", "password");
  expect(revealRequests).toBe(0);
  await page.getByRole("button", { name: "Reveal API key" }).click();
  await expect(saved).toHaveValue("fixture-saved-key");
  await page.getByRole("button", { name: "Hide API key" }).click();
  await expect(saved).toHaveValue("••••••••");
  await page.getByRole("button", { name: "Reveal API key" }).click();
  await expect(saved).toHaveValue("fixture-saved-key");
  await claude.click();
  await expect(saved).toHaveCount(0);
  await openAI.click();
  await expect(saved).toHaveValue("••••••••");
  expect(revealRequests).toBe(2);

  await claude.click();
  const keyInput = page.getByLabel("API key", { exact: true });
  await expect(keyInput).toHaveAttribute("type", "password");
  await keyInput.fill("rejected-fixture");
  await keyInput.press("Enter");
  await expect(settings.getByRole("alert")).toHaveText(
    "The provider rejected this API key. Check it and try again."
  );
  await keyInput.fill("accepted-fixture");
  await page.getByRole("button", { name: "Configure", exact: true }).click();
  await expect(
    page.getByText("Enabled anthropic in global OpenCode settings.")
  ).toBeVisible();
  await expect(
    claude.getByText("Authenticated", { exact: true })
  ).toBeVisible();

  await page.getByRole("button", { name: CUSTOM_ROW }).click();
  await expect(
    page.getByText("Use OpenCode auth login to authenticate this provider.")
  ).toBeVisible();
  await settings.getByRole("button", { name: "Voice & Speech" }).click();
  await expect(
    page.getByRole("dialog", { name: "Voice & Speech" })
  ).toBeVisible();
  await page.getByRole("button", { name: "Devices" }).click();
  await expect(
    page.getByRole("dialog", { name: "Device access" })
  ).toBeVisible();
  await page.getByRole("button", { name: "Providers", exact: true }).click();
  await expect(search).toBeVisible();
  await page.mouse.click(2, 2);
  await expect(search).toBeHidden();
});

test("secret routes reject non-local origins and forward local authenticated requests", async ({
  page,
}) => {
  await signIn(page);
  const path = "/api/opencode/provider-api-key";
  const providerID = `missing-${crypto.randomUUID()}`;
  const rejected = await page.request.post(path, {
    data: { providerID },
    headers: { origin: "https://remote.example" },
  });
  expect(rejected.status()).toBe(403);
  expect(rejected.headers()["cache-control"]).toBe("no-store");

  const local = await page.evaluate(
    async ({ path, providerID }) => {
      const response = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ providerID }),
      });
      return {
        status: response.status,
        cacheControl: response.headers.get("cache-control"),
        body: await response.json(),
      };
    },
    { path, providerID }
  );
  expect(local).toEqual({
    status: 200,
    cacheControl: "no-store",
    body: { providerID, key: null },
  });
});
