import { expect, test } from "bun:test";
import { getApiKeyTarget } from "./api-key-targets";
import {
  apiKeyValidationMayUseModel,
  hasApiKeyVerifier,
  validateCustomProviderApiKey,
  validateProviderApiKey,
} from "./api-key-validator";
import { catalogApiKeyTargets } from "./catalog-api-key-targets.generated";

const syntheticAuthorization = /^Bearer sk-chorus-control-[a-f0-9-]+$/;
const modelList = { data: [{ id: "fixture-model" }] };
const API_INPUT = { providerID: "deepseek", key: "fixture-deepseek-key" };
const DEEPSEEK_MODELS = "https://api.deepseek.com/models";
const DEEPSEEK_CHAT = "https://api.deepseek.com/chat/completions";

test.each([
  [
    "anthropic",
    "https://api.anthropic.com/v1/models?limit=1",
    "2026-10-21",
    modelList,
  ],
  ["openai", "https://api.openai.com/v1/models", null, modelList],
  [
    "openrouter",
    "https://openrouter.ai/api/v1/key",
    null,
    { data: { label: "fixture" } },
  ],
  ["groq", "https://api.groq.com/openai/v1/models", null, modelList],
  [
    "vercel",
    "https://ai-gateway.vercel.sh/v1/credits",
    null,
    { balance: "4.99999992", total_used: "0.00000008" },
  ],
])("validates %s against its own HTTPS endpoint", async (providerID, url, version, payload) => {
  await expect(
    validateProviderApiKey({ providerID, key: "sample" }, (target, init) => {
      expect(target).toBe(url);
      expect(init.method).toBe("GET");
      expect(init.redirect).toBe("error");
      expect(init.signal).toBeInstanceOf(AbortSignal);
      const headers = new Headers(init.headers);
      expect(headers.get("authorization")).toBe("Bearer sample");
      expect(headers.get("anthropic-version")).toBe(version);
      return Promise.resolve(Response.json(payload));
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

test("sends Gemini's key in the header and recognizes its invalid key response", async () => {
  await expect(
    validateProviderApiKey(
      { providerID: "google", key: "sample" },
      (target, init) => {
        expect(target).toBe(
          "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1"
        );
        expect(new Headers(init.headers).get("x-goog-api-key")).toBe("sample");
        expect(new Headers(init.headers).has("authorization")).toBe(false);
        return Promise.resolve(
          Response.json(
            { error: { details: [{ reason: "API_KEY_INVALID" }] } },
            { status: 400 }
          )
        );
      }
    )
  ).resolves.toBe("invalid");
});

test("rejects a key when the credential check reports invalid in a 200 body", async () => {
  await expect(
    validateProviderApiKey(
      { providerID: "cohere", key: "sample" },
      (target, init) => {
        expect(target).toBe("https://api.cohere.com/v1/check-api-key");
        expect(init.method).toBe("POST");
        return Promise.resolve(Response.json({ valid: false }));
      }
    )
  ).resolves.toBe("invalid");
});

test("does not treat a non-API HTML response as proof of authorization", async () => {
  await expect(
    validateProviderApiKey(API_INPUT, () =>
      Promise.resolve(new Response("<html>Welcome</html>"))
    )
  ).resolves.toBe("unavailable");
});

test("checks a compatible models endpoint with a separate invalid key", async () => {
  const credentials: Array<string | null> = [];
  await expect(
    validateProviderApiKey(API_INPUT, (target, init) => {
      expect(target).toBe(DEEPSEEK_MODELS);
      expect(init.method).toBe("GET");
      expect(init.redirect).toBe("error");
      const authorization = new Headers(init.headers).get("authorization");
      credentials.push(authorization);
      return Promise.resolve(
        authorization === `Bearer ${API_INPUT.key}`
          ? Response.json(modelList)
          : new Response(null, { status: 401 })
      );
    })
  ).resolves.toBe("valid");
  expect(credentials).toEqual([
    `Bearer ${API_INPUT.key}`,
    expect.stringMatching(syntheticAuthorization),
  ]);
});

test("only uses the candidate for one bounded test prompt when models are public", async () => {
  const inferenceKeys: Array<string | null> = [];
  const apiResult = await validateProviderApiKey(API_INPUT, (target, init) => {
    if (target === DEEPSEEK_MODELS) {
      return Promise.resolve(Response.json(modelList));
    }
    expect(target).toBe(DEEPSEEK_CHAT);
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      model: "deepseek-flash",
      messages: [{ content: "Reply OK.", role: "user" }],
      max_tokens: 1,
    });
    const authorization = new Headers(init.headers).get("authorization");
    inferenceKeys.push(authorization);
    return Promise.resolve(
      authorization === `Bearer ${API_INPUT.key}`
        ? Response.json({ choices: [{ message: { role: "assistant" } }] })
        : new Response(null, { status: 401 })
    );
  });
  expect(apiResult).toBe("valid");
  expect(inferenceKeys).toEqual([
    expect.stringMatching(syntheticAuthorization),
    `Bearer ${API_INPUT.key}`,
  ]);
});

test("does not accept a key or use it for inference if the provider accepts any credential", async () => {
  const submittedUrls: string[] = [];
  await expect(
    validateProviderApiKey(API_INPUT, (target, init) => {
      if (
        new Headers(init.headers).get("authorization") ===
        `Bearer ${API_INPUT.key}`
      ) {
        submittedUrls.push(target);
      }
      return Promise.resolve(
        target === DEEPSEEK_MODELS
          ? Response.json(modelList)
          : Response.json({ choices: [{ message: { role: "assistant" } }] })
      );
    })
  ).resolves.toBe("unavailable");
  expect(submittedUrls).toEqual([DEEPSEEK_MODELS]);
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

test("covers the eligible stock catalog with fixed, public HTTPS destinations", () => {
  expect(catalogApiKeyTargets).toHaveLength(288);
  const projectedIDs = new Set<string>();
  for (const [id] of catalogApiKeyTargets) {
    projectedIDs.add(id);
    const target = getApiKeyTarget(id);
    expect(target?.probe?.url).toStartWith("https://");
    if (target?.kind === "compare" && target.inference) {
      expect(new URL(target.inference.url).host).toBe(
        new URL(target.probe?.url ?? "").host
      );
    }
  }
  expect(projectedIDs.size).toBe(catalogApiKeyTargets.length);
  for (const id of [
    "github-copilot",
    "azure",
    "lmstudio",
    "google-vertex",
    "cloudflare-workers-ai",
    "databricks",
  ]) {
    expect(hasApiKeyVerifier(id)).toBe(false);
  }
  expect(apiKeyValidationMayUseModel("deepseek")).toBe(true);
  expect(apiKeyValidationMayUseModel("anthropic")).toBe(false);
});

test.each([
  ["public", "unavailable"],
  ["protected", "valid"],
  ["denied", "invalid"],
  ["redirect", "unavailable"],
] as const)("checks custom keys against a %s model catalog without inference", async (mode, expected) => {
  const requests: string[] = [];
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      requests.push(`${request.method} ${new URL(request.url).pathname}`);
      if (mode === "redirect") {
        return Response.redirect(new URL("/other", request.url).href);
      }
      if (
        mode === "public" ||
        (mode === "protected" &&
          request.headers.get("authorization") === "Bearer sample")
      ) {
        return Response.json(modelList);
      }
      return new Response(null, { status: 401 });
    },
  });
  expect(
    await validateCustomProviderApiKey(`${server.url.origin}/v1`, "sample")
  ).toBe(expected);
  expect(requests).toEqual(["GET /v1/models", "GET /v1/models"]);
});
