import { expect, test } from "bun:test";
import {
  opencodeConfigureCustomProviderInputSchema,
  opencodeProviderOauthAuthorizationSchema,
} from "./providers";

test.each([
  ["https://example.com/v1", true],
  ["http://127.0.0.1:8080/v1", true],
  ["http://example.com/v1", false],
  ["blob:http://localhost/uuid", false],
  ["blob:https://127.0.0.1/uuid", false],
] as const)("validates the URL scheme for provider setup and OAuth at %s", (url, allowed) => {
  const endpoint = opencodeConfigureCustomProviderInputSchema.safeParse({
    baseURL: url,
    models: [{ id: "model", name: "Model" }],
    name: "Gateway",
    providerID: "gateway",
  });
  const authorization = opencodeProviderOauthAuthorizationSchema.safeParse({
    instructions: "Sign in",
    method: "auto",
    url,
  });
  expect([endpoint.success, authorization.success]).toEqual([allowed, allowed]);
});
