import { expect, mock, test } from "bun:test";
import type { OpencodeProviderOauthAuthorization } from "@chorus/contracts";
import { ProviderOauthFlow } from "./oauth";

function fixture(
  options: {
    authorization?: Partial<OpencodeProviderOauthAuthorization>;
    callbackResult?: Promise<boolean>;
  } = {}
) {
  const sdk = {
    getAuthMethods: mock(async () => ({
      methods: [
        { label: "API key", type: "api" as const },
        {
          label: "Browser sign-in",
          type: "oauth" as const,
          prompts: [
            {
              type: "select" as const,
              key: "deployment",
              message: "Deployment",
              options: [
                { label: "Public", value: "public" },
                { label: "Enterprise", value: "enterprise" },
              ],
            },
            {
              type: "text" as const,
              key: "domain",
              message: "Domain",
              when: {
                key: "deployment",
                op: "eq" as const,
                value: "enterprise",
              },
            },
          ],
        },
      ],
    })),
    authorizeOauth: mock(async () => ({
      instructions: "Continue in your browser",
      method: "auto" as const,
      url: "https://accounts.example.com/authorize",
      ...options.authorization,
    })),
    completeOauth: mock(() => options.callbackResult ?? Promise.resolve(true)),
  };
  const enableProvider = mock(async (providerID: string) => [providerID]);
  const flow = new ProviderOauthFlow({
    enableProvider,
    providers: sdk,
    waitForProviderWrites: async () => undefined,
  });
  return { enableProvider, flow, sdk };
}

test("lists the OAuth methods with their original OpenCode indices", async () => {
  const { flow } = fixture();
  const { methods } = await flow.listMethods("provider");
  expect(methods.map(({ method, label }) => ({ method, label }))).toEqual([
    { method: 1, label: "Browser sign-in" },
  ]);
  await expect(
    flow.start({ method: 0, providerID: "provider" })
  ).resolves.toEqual({ kind: "unsupported" });
});

test("checks choices and forwards only visible OpenCode prompt inputs", async () => {
  const { flow, sdk } = fixture();
  await expect(
    flow.start({
      inputs: { deployment: "unknown" },
      method: 1,
      providerID: "provider",
    })
  ).resolves.toEqual({ kind: "invalid_inputs" });
  expect(sdk.authorizeOauth).not.toHaveBeenCalled();

  const input = {
    inputs: { domain: "hidden.example.com", ignored: "ignored" },
    method: 1,
    providerID: "provider",
  };
  const started = await flow.start(input);
  expect(started.kind).toBe("started");
  await expect(flow.start(input)).resolves.toEqual(started);
  await expect(
    flow.start({ method: 1, providerID: "other-provider" })
  ).resolves.toEqual({ kind: "busy" });
  expect(sdk.authorizeOauth).toHaveBeenCalledTimes(1);
  expect(sdk.authorizeOauth).toHaveBeenCalledWith({
    inputs: { deployment: "public" },
    method: 1,
    providerID: "provider",
    signal: expect.any(AbortSignal),
  });
});

test.each([
  "javascript:alert(1)",
  "http://accounts.example.com/authorize",
  "https://user:password@accounts.example.com/authorize",
])("rejects unsafe OAuth authorization URL %s", async (url) => {
  const { flow } = fixture({ authorization: { url } });
  await expect(
    flow.start({ method: 1, providerID: "provider" })
  ).resolves.toEqual({ kind: "failed" });
});

test("polls for one automatic exchange and enables the global provider on success", async () => {
  const exchange = Promise.withResolvers<boolean>();
  const { enableProvider, flow, sdk } = fixture({
    callbackResult: exchange.promise,
  });
  const input = { method: 1, providerID: "provider" };
  const started = await flow.start(input);
  if (started.kind !== "started") {
    throw new Error("Expected an OAuth attempt");
  }
  const { attemptID } = started.payload;
  expect(flow.complete({ attemptID: crypto.randomUUID() })).toEqual({
    kind: "failed",
  });
  expect(flow.complete({ attemptID })).toEqual({ kind: "pending" });
  expect(flow.inProgress).toBe(true);
  expect(flow.complete({ attemptID })).toEqual({ kind: "pending" });
  expect(flow.complete({ attemptID, cancel: true })).toEqual({
    kind: "pending",
  });
  await expect(flow.start(input)).resolves.toEqual({
    kind: "started",
    payload: { ...started.payload, exchanging: true },
  });
  expect(sdk.authorizeOauth).toHaveBeenCalledTimes(1);
  await Bun.sleep(0);
  expect(sdk.completeOauth).toHaveBeenCalledTimes(1);
  expect(sdk.completeOauth).toHaveBeenCalledWith({
    providerID: "provider",
    method: 1,
    code: undefined,
    signal: expect.any(AbortSignal),
  });
  expect(enableProvider).not.toHaveBeenCalled();
  exchange.resolve(true);
  await Bun.sleep(0);
  expect(flow.complete({ attemptID })).toEqual({
    kind: "configured",
    providerIDs: ["provider"],
  });
  expect(flow.inProgress).toBe(false);
  expect(sdk.completeOauth).toHaveBeenCalledTimes(1);
  expect(enableProvider).toHaveBeenCalledTimes(1);
});

test("cancels a waiting authorization without exchanging credentials", async () => {
  const { flow, sdk } = fixture();
  const input = { method: 1, providerID: "provider" };
  const started = await flow.start(input);
  if (started.kind !== "started") {
    throw new Error("Expected an OAuth attempt");
  }
  const { attemptID } = started.payload;
  expect(flow.complete({ attemptID, cancel: true })).toEqual({
    kind: "failed",
  });
  expect(flow.complete({ attemptID })).toEqual({ kind: "failed" });
  expect(flow.inProgress).toBe(false);
  expect(sdk.completeOauth).not.toHaveBeenCalled();
  expect(await flow.start(input)).not.toEqual(started);
});

test("requires a code when the provider asks for one and allows a new attempt after failure", async () => {
  const { enableProvider, flow, sdk } = fixture({
    authorization: { method: "code" },
    callbackResult: Promise.resolve(false),
  });
  const input = { method: 1, providerID: "provider" };
  const started = await flow.start(input);
  if (started.kind !== "started") {
    throw new Error("Expected an OAuth attempt");
  }
  const { attemptID } = started.payload;
  expect(flow.complete({ attemptID })).toEqual({ kind: "failed" });
  expect(sdk.completeOauth).not.toHaveBeenCalled();
  expect(flow.complete({ attemptID, code: "sample-code" })).toEqual({
    kind: "pending",
  });
  await Bun.sleep(0);
  expect(sdk.completeOauth).toHaveBeenCalledWith({
    providerID: "provider",
    method: 1,
    code: "sample-code",
    signal: expect.any(AbortSignal),
  });
  expect(flow.complete({ attemptID })).toEqual({ kind: "failed" });
  expect(enableProvider).not.toHaveBeenCalled();
  const restarted = await flow.start(input);
  expect(restarted.kind).toBe("started");
  expect(restarted).not.toEqual(started);
});
