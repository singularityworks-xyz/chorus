import {
  opencodeProviderApiKeyRequestSchema,
  opencodeProviderOauthCompleteInputSchema,
  opencodeProviderOauthStartInputSchema,
} from "@chorus/contracts";
import { Elysia, status } from "elysia";
import type { ProviderOauthFlow } from "../projects/providers/oauth";
import { parseLocalProviderJson } from "./provider-local-request";

export function createProviderOauthRoutes(
  oauth: Pick<ProviderOauthFlow, "complete" | "listMethods" | "start">
) {
  return new Elysia()
    .post(
      "/opencode/provider-oauth-methods",
      async ({ request, server, set }) => {
        set.headers["cache-control"] = "no-store";
        const input = await parseLocalProviderJson(
          request,
          server,
          opencodeProviderApiKeyRequestSchema
        );
        if (input instanceof Response) {
          return input;
        }
        try {
          return await oauth.listMethods(input.providerID);
        } catch {
          return status(502, { code: "provider_oauth_methods_unavailable" });
        }
      },
      { parse: "none" }
    )
    .post(
      "/opencode/provider-oauth-start",
      async ({ request, server, set }) => {
        set.headers["cache-control"] = "no-store";
        const input = await parseLocalProviderJson(
          request,
          server,
          opencodeProviderOauthStartInputSchema
        );
        if (input instanceof Response) {
          return input;
        }
        const result = await oauth.start(input);
        switch (result.kind) {
          case "started":
            return result.payload;
          case "busy":
            return status(409, { code: "provider_oauth_in_progress" });
          case "unsupported":
            return status(422, { code: "provider_oauth_unsupported" });
          case "invalid_inputs":
            return status(422, { code: "provider_oauth_inputs_invalid" });
          case "failed":
            return status(502, { code: "provider_oauth_start_failed" });
          default:
            return result satisfies never;
        }
      },
      { parse: "none" }
    )
    .post(
      "/opencode/provider-oauth-complete",
      async ({ request, server, set }) => {
        set.headers["cache-control"] = "no-store";
        const input = await parseLocalProviderJson(
          request,
          server,
          opencodeProviderOauthCompleteInputSchema
        );
        return input instanceof Response ? input : oauth.complete(input);
      },
      { parse: "none" }
    );
}
