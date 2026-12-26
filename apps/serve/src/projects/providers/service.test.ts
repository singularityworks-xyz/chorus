import { expect, mock, test } from "bun:test";
import { OpenCodeAdapter } from "@chorus/oc-adapter";
import { ProjectEngineContext } from "../engine-context";
import type { validateProviderApiKey } from "./api-key-validator";
import { ProviderService } from "./service";

function createService(
  validation: Awaited<ReturnType<typeof validateProviderApiKey>> = "valid",
  savedKey?: string
) {
  const writes: string[] = [];
  let globalConfig: { provider?: Record<string, unknown> } = {
    provider: { openrouter: {} },
  };
  let configuredDirectory: string | undefined;
  let updatedConfig: { provider?: Record<string, unknown> } | undefined;
  const providerCatalog = {
    all: [
      {
        id: "openai",
        name: "OpenAI",
        models: {
          "gpt-5": {
            id: "gpt-5",
            name: "GPT-5",
            release_date: "2025-01-01",
            capabilities: {
              attachment: true,
              reasoning: true,
              temperature: true,
              toolcall: true,
            },
            status: "active" as const,
          },
        },
      },
      { id: "anthropic", name: "Anthropic", models: {} },
      { id: "deepseek", name: "DeepSeek", models: {} },
    ],
    default: { openai: "gpt-5" },
    connected: ["openai"],
  };
  const providerList = mock(() => Promise.resolve({ data: providerCatalog }));
  const providerAuth = mock(() =>
    Promise.resolve({
      data: {
        openai: [
          { label: "API key", type: "api" as const },
          { label: "Sign in", type: "oauth" as const },
        ],
      },
    })
  );
  const getConfig = mock(() => Promise.resolve({ data: globalConfig }));
  const updateConfig = mock(({ config }: { config: typeof globalConfig }) => {
    writes.push("configure");
    updatedConfig = config;
    globalConfig = config;
    return Promise.resolve({ data: config });
  });
  const setAuth = mock(() => {
    writes.push("auth.set");
    return Promise.resolve({ data: true });
  });
  const adapter = new OpenCodeAdapter({
    auth: { set: setAuth },
    global: {
      config: {
        get: getConfig,
        update: updateConfig,
      },
    },
    provider: {
      list: providerList,
      auth: providerAuth,
      oauth: {
        authorize: async () => ({
          data: {
            instructions: "Continue in your browser",
            method: "auto",
            url: "https://accounts.example.com/authorize",
          },
        }),
      },
    },
  } as never);
  const engine = new ProjectEngineContext({
    baseUrl: "http://127.0.0.1:4096",
    engineAdapterForDirectory: (directory) => {
      configuredDirectory = directory;
      return Promise.resolve(adapter);
    },
    globalAdapter: adapter,
  });
  const validateApiKey = mock(() => {
    writes.push("validate");
    return Promise.resolve(validation);
  });
  const service = new ProviderService({
    defaultDirectory: "/host-default",
    credentialStore: {
      listCredentials: async () => ({
        credentials: savedKey ? [{ id: "sample-gateway", type: "api" }] : [],
      }),
      readApiKey: async () => savedKey ?? null,
    },
    engine,
    validateApiKey,
  });

  return {
    getConfig,
    providerAuth,
    providerList,
    service,
    setAuth,
    updateConfig,
    validateApiKey,
    values: () => ({ configuredDirectory, globalConfig, updatedConfig }),
    writes,
  };
}

test("configured providers are read from the application-wide OpenCode config", async () => {
  const fixture = createService();

  await expect(fixture.service.listConfiguredProviders()).resolves.toEqual({
    providerIDs: ["openrouter"],
  });
  expect(fixture.values().configuredDirectory).toBeUndefined();
});

test("global provider status is independent of a board engine", async () => {
  const fixture = createService();

  await expect(fixture.service.listProviders()).resolves.toEqual({
    providers: [
      {
        connected: true,
        id: "openai",
        modelCount: 1,
        name: "OpenAI",
        supportsApi: true,
        supportsApiKeySetup: true,
        supportsOauth: true,
      },
      {
        connected: false,
        id: "anthropic",
        modelCount: 0,
        name: "Anthropic",
        supportsApi: false,
        supportsApiKeySetup: true,
        supportsOauth: false,
      },
      {
        apiKeyValidationMayUseModel: true,
        connected: false,
        id: "deepseek",
        modelCount: 0,
        name: "DeepSeek",
        supportsApi: false,
        supportsApiKeySetup: true,
        supportsOauth: false,
      },
    ],
  });
  expect(fixture.values().configuredDirectory).toBeUndefined();
});

test("validates an API key before saving it and enabling its provider", async () => {
  const fixture = createService();
  await expect(
    fixture.service.configureProviderApiKey({
      providerID: "anthropic",
      key: "sample",
    })
  ).resolves.toEqual({
    kind: "configured",
    payload: { configured: true, providerIDs: ["anthropic", "openrouter"] },
  });
  expect(fixture.writes).toEqual(["validate", "auth.set", "configure"]);
  expect(fixture.setAuth).toHaveBeenCalledWith({
    auth: { type: "api", key: "sample" },
    providerID: "anthropic",
  });
});

test.each([
  "invalid",
  "unavailable",
] as const)("%s API keys cannot change global settings", async (kind) => {
  const fixture = createService(kind);
  await expect(
    fixture.service.configureProviderApiKey({
      providerID: "openai",
      key: "sample",
    })
  ).resolves.toEqual({ kind });
  expect(fixture.writes).toEqual(["validate"]);
});

test("rejects unsupported and absent providers before verification", async () => {
  const fixture = createService();
  for (const providerID of ["custom", "openrouter"]) {
    await expect(
      fixture.service.configureProviderApiKey({ providerID, key: "sample" })
    ).resolves.toEqual({ kind: "unsupported" });
  }
  expect(fixture.writes).toEqual([]);
});

test("concurrent API key setup preserves both global providers", async () => {
  const fixture = createService();
  const results = await Promise.all([
    fixture.service.configureProviderApiKey({
      providerID: "openai",
      key: "sample-one",
    }),
    fixture.service.configureProviderApiKey({
      providerID: "anthropic",
      key: "sample-two",
    }),
  ]);
  expect(results.map(({ kind }) => kind)).toEqual(["configured", "configured"]);
  expect(fixture.setAuth).toHaveBeenCalledTimes(2);
  await expect(fixture.service.listConfiguredProviders()).resolves.toEqual({
    providerIDs: ["anthropic", "openai", "openrouter"],
  });
});

test("waiting OAuth protects the pending engine state from conflicting provider updates", async () => {
  const { service, writes } = createService();
  const started = await service.oauth.start({
    method: 1,
    providerID: "openai",
  });
  if (started.kind !== "started") {
    throw new Error("Expected an OAuth attempt");
  }
  const input = { providerID: "anthropic", key: "sample" };
  await expect(service.configureProviderApiKey(input)).resolves.toEqual({
    kind: "busy",
  });
  await expect(service.configureProvider(input)).resolves.toBe(false);
  expect(writes).toHaveLength(0);

  service.oauth.complete({
    attemptID: started.payload.attemptID,
    cancel: true,
  });
  expect((await service.configureProviderApiKey(input)).kind).toBe(
    "configured"
  );
  expect(writes).toEqual(["validate", "auth.set", "configure"]);
});

test("global model catalog is independent of a board engine", async () => {
  const fixture = createService();

  const catalog = await fixture.service.listModels();

  expect(catalog.defaultModel).toEqual({
    modelID: "gpt-5",
    providerID: "openai",
  });
  expect(catalog.models).toHaveLength(1);
  expect(fixture.values().configuredDirectory).toBeUndefined();
});

test("global provider setup updates one shared config without a board directory", async () => {
  const fixture = createService();

  await expect(
    fixture.service.configureProvider({ providerID: "anthropic" })
  ).resolves.toBe(true);

  expect(fixture.updateConfig).toHaveBeenCalledTimes(1);
  expect(fixture.values().updatedConfig?.provider).toEqual({
    openrouter: {},
    anthropic: {},
  });
  expect(fixture.values().configuredDirectory).toBeUndefined();
});

test.each([
  ["other-key", "conflict"],
  ["sample", "configured"],
] as const)("protects a stored credential without a provider config when retrying with %s", async (apiKey, expected) => {
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      return request.headers.get("authorization") === `Bearer ${apiKey}`
        ? Response.json({ data: [{ id: "model" }] })
        : new Response(null, { status: 401 });
    },
  });
  const fixture = createService("valid", "sample");
  const result = await fixture.service.configureCustomProvider({
    apiKey,
    baseURL: server.url.origin,
    models: [{ id: "model", name: "Model" }],
    name: "Gateway",
    providerID: "sample-gateway",
  });
  expect(result.kind).toBe(expected);
  expect(fixture.writes).toEqual(
    expected === "configured" ? ["configure"] : []
  );
});

test("allows a custom provider without an API key", async () => {
  const fixture = createService();
  const result = await fixture.service.configureCustomProvider({
    baseURL: "http://localhost:11434/v1",
    models: [{ id: "model", name: "Model" }],
    name: "Local",
    providerID: "sample-gateway",
  });
  expect(result.kind).toBe("configured");
  expect(fixture.writes).toEqual(["configure"]);
});
