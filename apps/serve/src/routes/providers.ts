import {
  opencodeConfigureCustomProviderInputSchema,
  opencodeConfigureProviderApiKeyInputSchema,
  opencodeProviderApiKeyRequestSchema,
} from "@chorus/contracts";
import { createLogger } from "@chorus/logger";
import { Elysia, status, t } from "elysia";
import type { ProviderService } from "../projects/providers/service";
import { parseLocalProviderJson } from "./provider-local-request";
import { createProviderOauthRoutes } from "./provider-oauth";

const logger = createLogger(
  {
    env: process.env.NODE_ENV === "production" ? "production" : "development",
  },
  "SERVE:PROVIDER-ROUTES"
);

export function createProviderRoutes(
  providerService: Pick<
    ProviderService,
    | "configureCustomProvider"
    | "configureProviderApiKey"
    | "configureProvider"
    | "launchAuthLogin"
    | "listConfiguredProviders"
    | "listCredentials"
    | "listModels"
    | "listModelsForDirectory"
    | "listProviders"
    | "listProvidersForDirectory"
    | "openModels"
    | "readProviderApiKey"
    | "runConnect"
  > & { oauth: Parameters<typeof createProviderOauthRoutes>[0] }
) {
  return new Elysia()
    .use(createProviderOauthRoutes(providerService.oauth))
    .get(
      "/providers",
      ({ query }) => {
        logger.debug("route:providers", {
          directory: query.directory ?? null,
        });
        return query.directory
          ? providerService.listProvidersForDirectory(query.directory)
          : providerService.listProviders();
      },
      {
        query: t.Object({
          directory: t.Optional(t.String()),
        }),
      }
    )
    .get("/opencode/auth-credentials", () => {
      logger.debug("route:auth-credentials");
      return providerService.listCredentials();
    })
    .get("/opencode/configured-providers", () => {
      logger.debug("route:configured-providers");
      return providerService.listConfiguredProviders();
    })
    .post(
      "/opencode/configure-custom-provider",
      async ({ request, server, set }) => {
        set.headers["cache-control"] = "no-store";
        const input = await parseLocalProviderJson(
          request,
          server,
          opencodeConfigureCustomProviderInputSchema
        );
        if (input instanceof Response) {
          return input;
        }
        try {
          const result = await providerService.configureCustomProvider(input);
          switch (result.kind) {
            case "configured":
              return result.payload;
            case "conflict":
              return status(409, { code: "custom_provider_id_in_use" });
            case "invalid":
              return status(422, { code: "provider_api_key_invalid" });
            case "unavailable":
              return status(503, {
                code: "custom_provider_validation_unavailable",
              });
            case "busy":
              return status(409, { code: "provider_auth_in_progress" });
            case "save_failed":
              return status(502, { code: "custom_provider_save_failed" });
            default:
              return result satisfies never;
          }
        } catch {
          return status(502, { code: "custom_provider_save_failed" });
        }
      },
      { parse: "none" }
    )
    .post(
      "/opencode/provider-api-key",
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
          return await providerService.readProviderApiKey(input.providerID);
        } catch {
          return status(502, { code: "provider_api_key_read_failed" });
        }
      },
      { parse: "none" }
    )
    .post(
      "/opencode/configure-provider-api-key",
      async ({ request, server, set }) => {
        set.headers["cache-control"] = "no-store";
        const input = await parseLocalProviderJson(
          request,
          server,
          opencodeConfigureProviderApiKeyInputSchema
        );
        if (input instanceof Response) {
          return input;
        }
        try {
          const result = await providerService.configureProviderApiKey(input);
          switch (result.kind) {
            case "configured":
              return result.payload;
            case "invalid":
              return status(422, { code: "provider_api_key_invalid" });
            case "unsupported":
              return status(422, {
                code: "provider_api_key_setup_unsupported",
              });
            case "unavailable":
              return status(503, {
                code: "provider_api_key_validation_unavailable",
              });
            case "save_failed":
              return status(502, { code: "provider_api_key_save_failed" });
            case "busy":
              return status(409, { code: "provider_auth_in_progress" });
            default:
              return result satisfies never;
          }
        } catch {
          return status(502, { code: "provider_api_key_save_failed" });
        }
      },
      { parse: "none" }
    )
    .get(
      "/models",
      ({ query }) => {
        logger.debug("route:models", {
          directory: query.directory ?? null,
        });
        return query.directory
          ? providerService.listModelsForDirectory(query.directory)
          : providerService.listModels();
      },
      {
        query: t.Object({
          directory: t.Optional(t.String()),
        }),
      }
    )
    .post(
      "/opencode/configure-provider",
      async ({ body }) => {
        logger.info("route:configure-provider", {
          directory: body.directory ?? null,
          providerID: body.providerID,
        });
        const configured = await providerService.configureProvider({
          directory: body.directory,
          providerID: body.providerID,
        });
        if (!configured) {
          return status(409, { code: "provider_auth_in_progress" });
        }
        const catalog = await providerService.listConfiguredProviders();
        return {
          configured,
          providerIDs: catalog.providerIDs,
        };
      },
      {
        body: t.Object({
          directory: t.Optional(t.String()),
          providerID: t.String(),
        }),
      }
    )
    .post(
      "/opencode/models",
      async ({ body }) => {
        logger.info("route:open-models");
        return {
          opened: await providerService.openModels(body.directory),
        };
      },
      {
        body: t.Object({
          directory: t.Optional(t.String()),
        }),
      }
    )
    .post(
      "/opencode/connect",
      async ({ body }) => {
        logger.info("route:run-connect");
        return {
          opened: await providerService.runConnect(body.directory),
        };
      },
      {
        body: t.Object({
          directory: t.Optional(t.String()),
        }),
      }
    )
    .post(
      "/opencode/auth-login",
      async ({ body }) => {
        logger.info("route:auth-login");
        return {
          launched: await providerService.launchAuthLogin(body.directory),
        };
      },
      {
        body: t.Object({
          directory: t.Optional(t.String()),
        }),
      }
    );
}
