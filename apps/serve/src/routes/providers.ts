import {
  isLocalHttpOrigin,
  LOCAL_PROVIDER_ORIGIN_HEADER,
  opencodeConfigureProviderApiKeyInputSchema,
  opencodeProviderApiKeyRequestSchema,
} from "@chorus/contracts";
import { createLogger } from "@chorus/logger";
import { Elysia, status, t } from "elysia";
import { isLoopbackAddress } from "../auth/local-access";
import { clientIp } from "../auth/routes";
import type { ProviderService } from "../projects/providers/service";

const logger = createLogger(
  {
    env: process.env.NODE_ENV === "production" ? "production" : "development",
  },
  "SERVE:PROVIDER-ROUTES"
);

function isLocalProviderRequest(request: Request, peerAddress: string) {
  return (
    isLoopbackAddress(peerAddress) &&
    isLocalHttpOrigin(new URL(request.url).origin) &&
    isLocalHttpOrigin(request.headers.get(LOCAL_PROVIDER_ORIGIN_HEADER)) &&
    !request.headers.has("origin")
  );
}

export function createProviderRoutes(
  providerService: Pick<
    ProviderService,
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
  >
) {
  return new Elysia()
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
      "/opencode/provider-api-key",
      async ({ request, server, set }) => {
        set.headers["cache-control"] = "no-store";
        if (
          !isLocalProviderRequest(request, clientIp(server ?? null, request))
        ) {
          return status(403, { code: "local_provider_request_required" });
        }
        const input = opencodeProviderApiKeyRequestSchema.safeParse(
          await request.json().catch(() => null)
        );
        if (!input.success) {
          return status(400, { code: "invalid_request" });
        }
        try {
          return await providerService.readProviderApiKey(
            input.data.providerID
          );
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
        if (
          !isLocalProviderRequest(request, clientIp(server ?? null, request))
        ) {
          return status(403, { code: "local_provider_request_required" });
        }
        const input = opencodeConfigureProviderApiKeyInputSchema.safeParse(
          await request.json().catch(() => null)
        );
        if (!input.success) {
          return status(400, { code: "invalid_request" });
        }
        try {
          const result = await providerService.configureProviderApiKey(
            input.data
          );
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
