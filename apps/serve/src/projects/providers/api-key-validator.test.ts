import { expect, test } from "bun:test";
import { validateProviderApiKey } from "./api-key-validator";

test.each([
  ["anthropic", "https://api.anthropic.com/v1/models?limit=1", "2026-10-21"],
  ["openai", "https://api.openai.com/v1/models", null],
  ["openrouter", "https://openrouter.ai/api/v1/key", null],
])("validates %s against its own HTTPS endpoint", async (providerID, url, version) => {
  await expect(
    validateProviderApiKey({ providerID, key: "sample" }, (target, init) => {
      expect(target).toBe(url);
      expect(init.redirect).toBe("error");
      expect(init.signal).toBeInstanceOf(AbortSignal);
      const headers = new Headers(init.headers);
      expect(headers.get("authorization")).toBe("Bearer sample");
      expect(headers.get("anthropic-version")).toBe(version);
      return Promise.resolve(new Response("{}", { status: 200 }));
    })
  ).resolves.toBe("valid");
});

test.each([
  [401, "invalid"],
  [403, "invalid"],
  [429, "unavailable"],
  [500, "unavailable"],
] as const)("maps status %i to %s", async (status, outcome) => {
  await expect(
    validateProviderApiKey({ providerID: "openai", key: "sample" }, () =>
      Promise.resolve(new Response(null, { status }))
    )
  ).resolves.toBe(outcome);
});

test("network errors produce an unavailable result", async () => {
  await expect(
    validateProviderApiKey({ providerID: "openai", key: "sample" }, () =>
      Promise.reject(new Error("Network error"))
    )
  ).resolves.toBe("unavailable");
});

test("does not send a key for an unsupported provider", async () => {
  let requested = false;
  await expect(
    validateProviderApiKey({ providerID: "custom", key: "sample" }, () => {
      requested = true;
      return Promise.resolve(new Response(null));
    })
  ).resolves.toBe("unsupported");
  expect(requested).toBe(false);
});
