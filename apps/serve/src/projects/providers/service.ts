import type {
  OpencodeConfigureCustomProviderInput,
  OpencodeConfiguredProviderCatalog,
  OpencodeConfigureProviderApiKeyInput,
  OpencodeConfigureProviderInput,
  OpencodeCredentialCatalog,
  OpencodeModelCatalog,
  OpencodeProviderCatalog,
} from "@chorus/contracts";
import { createLogger } from "@chorus/logger";
import type { OpencodeProviderCatalog as EngineProviderCatalog } from "@chorus/oc-adapter";
import { AuthLoginLauncher } from "../auth-login";
import { OpenCodeCredentialStore } from "../credential-store";
import type { ProjectEngineContext } from "../engine-context";
import {
  apiKeyValidationMayUseModel,
  hasApiKeyVerifier,
  validateCustomProviderApiKey,
  validateProviderApiKey,
} from "./api-key-validator";
import { ProviderOauthFlow } from "./oauth";

const logger = createLogger(
  {
    env: process.env.NODE_ENV === "production" ? "production" : "development",
  },
  "SERVE:PROVIDERS"
);

const OPENAI_COMPATIBLE_PROVIDER = "@ai-sdk/openai-compatible";
const TRAILING_SLASHES = /\/+$/;
type GlobalProviderConfig = NonNullable<
  Awaited<
    ReturnType<ProjectEngineContext["globalAdapter"]["config"]["getGlobal"]>
  >["provider"]
>[string];

export interface ProviderServiceOptions {
  authLoginLauncher?: AuthLoginLauncher;
  credentialStore?: Pick<
    OpenCodeCredentialStore,
    "listCredentials" | "readApiKey"
  >;
  defaultDirectory: string;
  engine: ProjectEngineContext;
  validateApiKey?: typeof validateProviderApiKey;
}

export class ProviderService {
  readonly oauth: ProviderOauthFlow;
  readonly #defaultDirectory: string;
  readonly #engine: ProjectEngineContext;
  readonly #globalAdapter: ProjectEngineContext["globalAdapter"];
  readonly #authLoginLauncher: AuthLoginLauncher;
  readonly #credentialStore: NonNullable<
    ProviderServiceOptions["credentialStore"]
  >;
  readonly #validateApiKey: typeof validateProviderApiKey;
  #providerWrites: Promise<unknown> = Promise.resolve();

  constructor(options: ProviderServiceOptions) {
    this.#defaultDirectory = options.defaultDirectory;
    this.#engine = options.engine;
    this.#globalAdapter = options.engine.globalAdapter;
    this.#authLoginLauncher =
      options.authLoginLauncher ?? new AuthLoginLauncher();
    this.#credentialStore =
      options.credentialStore ?? new OpenCodeCredentialStore();
    this.#validateApiKey = options.validateApiKey ?? validateProviderApiKey;
    this.oauth = new ProviderOauthFlow({
      providers: this.#globalAdapter.providers,
      waitForProviderWrites: () => this.#providerWrites,
      enableProvider: (providerID) =>
        this.#queueProviderWrite(async () => {
          await this.#configureProvider({ providerID });
          return (await this.listConfiguredProviders()).providerIDs;
        }),
    });
  }

  listModels(): Promise<OpencodeModelCatalog> {
    logger.debug("list-models:start", { directory: null });

    return this.#globalAdapter.providers.listModels().then((catalog) => {
      logger.info("list-models:done", {
        defaultModel: catalog.defaultModel
          ? `${catalog.defaultModel.providerID}/${catalog.defaultModel.modelID}`
          : null,
        modelCount: catalog.models.length,
      });

      return catalog;
    });
  }

  listCredentials(): Promise<OpencodeCredentialCatalog> {
    logger.debug("list-credentials:start");
    return this.#credentialStore.listCredentials().then((catalog) => {
      logger.info("list-credentials:done", {
        credentialCount: catalog.credentials.length,
      });
      return catalog;
    });
  }

  listConfiguredProviders(): Promise<OpencodeConfiguredProviderCatalog> {
    logger.debug("list-configured-providers:start");
    return this.#globalAdapter.config
      .listConfiguredProviders()
      .then((catalog) => {
        logger.info("list-configured-providers:done", {
          providerCount: catalog.providerIDs.length,
        });
        return catalog;
      });
  }

  async readProviderApiKey(providerID: string) {
    return {
      providerID,
      key: await this.#credentialStore.readApiKey(providerID),
    };
  }

  async configureProviderApiKey(input: OpencodeConfigureProviderApiKeyInput) {
    if (!hasApiKeyVerifier(input.providerID)) {
      return { kind: "unsupported" } as const;
    }
    if (this.oauth.inProgress) {
      return { kind: "busy" } as const;
    }
    const catalog = await this.listProviders();
    const provider = catalog.providers.find(
      ({ id }) => id === input.providerID
    );
    if (!provider?.supportsApiKeySetup) {
      return { kind: "unsupported" } as const;
    }
    const validation = await this.#validateApiKey(input);
    if (validation !== "valid") {
      return { kind: validation };
    }
    if (this.oauth.inProgress) {
      return { kind: "busy" } as const;
    }
    return this.#queueProviderWrite(async () => {
      if (!(await this.#globalAdapter.providers.setApiAuth(input))) {
        return { kind: "save_failed" } as const;
      }
      const configured = await this.#configureProvider({
        providerID: input.providerID,
      });
      const { providerIDs } = await this.listConfiguredProviders();
      return {
        kind: "configured",
        payload: { configured, providerIDs },
      } as const;
    });
  }

  async configureCustomProvider(input: OpencodeConfigureCustomProviderInput) {
    if (this.oauth.inProgress) {
      return { kind: "busy" } as const;
    }
    if (input.apiKey) {
      const validation = await validateCustomProviderApiKey(
        input.baseURL,
        input.apiKey
      );
      if (validation !== "valid") {
        return { kind: validation };
      }
    }

    return this.#queueProviderWrite(() => this.#writeCustomProvider(input));
  }

  async reloadInstance(directory: string): Promise<boolean> {
    await this.#validateDirectory(directory);
    logger.info("instance-reload:start", { directory });
    const adapter = await this.#adapterForDirectory(directory);

    const disposed = await adapter.instances.dispose({ directory });

    logger.info("instance-reload:done", {
      directory,
      disposed,
    });

    return disposed;
  }

  configureProvider(input: OpencodeConfigureProviderInput): Promise<boolean> {
    if (this.oauth.inProgress) {
      return Promise.resolve(false);
    }
    return this.#queueProviderWrite(() => this.#configureProvider(input));
  }

  #queueProviderWrite<T>(write: () => Promise<T>): Promise<T> {
    // OpenCode reads and rewrites its shared auth and config files on each update.
    const result = this.#providerWrites.then(write);
    this.#providerWrites = result.catch(() => undefined);
    return result;
  }

  async #writeCustomProvider(input: OpencodeConfigureCustomProviderInput) {
    if (this.oauth.inProgress) {
      return { kind: "busy" } as const;
    }
    const { apiKey, baseURL, models, name, providerID } = input;
    const { config, providers } = this.#globalAdapter;
    const [current, catalog, { credentials }] = await Promise.all([
      config.getGlobal(),
      providers.listProviders(),
      this.#credentialStore.listCredentials(),
    ]);
    const existing = current.provider?.[providerID];
    const sameConfiguration = matchesCustomProviderConfiguration(
      existing,
      input
    );
    if (
      hasApiKeyVerifier(providerID) ||
      (existing && !sameConfiguration) ||
      (!existing &&
        (current.disabled_providers?.includes(providerID) ||
          catalog.providers.some(({ id }) => id === providerID)))
    ) {
      return { kind: "conflict" } as const;
    }

    const credential = credentials.find(({ id }) => id === providerID);
    if (credential && credential.type !== "api") {
      return { kind: "conflict" } as const;
    }

    // A previous attempt may have stored the key before config persistence failed.
    if (credential && !sameConfiguration) {
      if (
        !apiKey ||
        (await this.#credentialStore.readApiKey(providerID)) !== apiKey
      ) {
        return { kind: "conflict" } as const;
      }
    } else if (
      apiKey &&
      !(await providers.setApiAuth({ key: apiKey, providerID }))
    ) {
      return { kind: "save_failed" } as const;
    }
    const updated = await config.updateGlobal({
      ...(sameConfiguration
        ? {}
        : {
            provider: {
              [providerID]: {
                models: Object.fromEntries(
                  models.map(({ id, name: modelName }) => [
                    id,
                    { name: modelName },
                  ])
                ),
                name,
                npm: OPENAI_COMPATIBLE_PROVIDER,
                options: { baseURL },
              },
            },
          }),
      ...(current.disabled_providers
        ? {
            disabled_providers: current.disabled_providers.filter(
              (id) => id !== providerID
            ),
          }
        : {}),
      ...(current.enabled_providers
        ? {
            enabled_providers: [
              ...new Set([...current.enabled_providers, providerID]),
            ],
          }
        : {}),
    });
    return {
      kind: "configured",
      payload: {
        configured: true,
        providerIDs: Object.keys(updated.provider ?? {}).sort((left, right) =>
          left.localeCompare(right)
        ),
      },
    } as const;
  }

  async #configureProvider(
    input: OpencodeConfigureProviderInput
  ): Promise<boolean> {
    if (input.directory) {
      await this.#validateDirectory(input.directory);
    }
    logger.info("configure-provider:start", {
      directory: input.directory ?? null,
      providerID: input.providerID,
    });

    const adapter = this.#globalAdapter;

    await adapter.config.configureGlobalProvider(input.providerID);

    if (input.directory) {
      await this.reloadInstance(input.directory);
    }

    const catalog = await adapter.config.listConfiguredProviders();

    logger.info("configure-provider:done", {
      directory: input.directory ?? null,
      providerID: input.providerID,
      configuredProviders: catalog.providerIDs.join(",") || null,
    });

    return true;
  }

  async listModelsForDirectory(
    directory: string
  ): Promise<OpencodeModelCatalog> {
    await this.#validateDirectory(directory);
    logger.debug("list-models:start", { directory });
    const adapter = await this.#adapterForDirectory(directory);

    return adapter.providers.listModels().then((catalog) => {
      logger.info("list-models:done", {
        defaultModel: catalog.defaultModel
          ? `${catalog.defaultModel.providerID}/${catalog.defaultModel.modelID}`
          : null,
        modelCount: catalog.models.length,
      });

      return catalog;
    });
  }

  listProviders(): Promise<OpencodeProviderCatalog> {
    logger.debug("list-providers:start", { directory: null });

    return this.#globalAdapter.providers.listProviders().then((catalog) => {
      logger.info("list-providers:done", {
        connectedCount: catalog.providers.filter(
          (provider) => provider.connected
        ).length,
        directory: null,
        providerCount: catalog.providers.length,
      });

      return withApiKeySetup(catalog);
    });
  }

  async listProvidersForDirectory(
    directory: string
  ): Promise<OpencodeProviderCatalog> {
    await this.#validateDirectory(directory);
    logger.debug("list-providers:start", { directory });
    const adapter = await this.#adapterForDirectory(directory);

    return adapter.providers
      .listProviders({
        directory,
      })
      .then((catalog) => {
        logger.info("list-providers:done", {
          connectedCount: catalog.providers.filter(
            (provider) => provider.connected
          ).length,
          directory,
          providerCount: catalog.providers.length,
        });

        return withApiKeySetup(catalog);
      });
  }

  async openModels(directory = this.#defaultDirectory): Promise<boolean> {
    await this.#validateDirectory(directory);
    logger.info("open-models:start", { directory });
    const adapter = await this.#adapterForDirectory(directory);

    return adapter.tui.openModels({ directory }).then((opened) => {
      if (opened) {
        logger.info("open-models:done", { directory, opened });
      } else {
        logger.warn("open-models:no-op", { directory, opened });
      }

      return opened;
    });
  }

  async runConnect(directory = this.#defaultDirectory): Promise<boolean> {
    if (this.oauth.inProgress) {
      return false;
    }
    await this.#validateDirectory(directory);
    logger.info("run-connect:start", { directory });
    const adapter = await this.#adapterForDirectory(directory);

    return adapter.tui.runConnect({ directory }).then((opened) => {
      if (opened) {
        logger.info("run-connect:done", { directory, opened });
      } else {
        logger.warn("run-connect:no-op", { directory, opened });
      }

      return opened;
    });
  }

  async launchAuthLogin(directory = this.#defaultDirectory): Promise<boolean> {
    if (this.oauth.inProgress) {
      return false;
    }
    await this.#validateDirectory(directory);
    logger.info("auth-login:start", { directory });
    const before = await this.#credentialStore.listCredentials();
    const launched = await this.#authLoginLauncher.launch(directory);

    if (launched) {
      const after = await this.#credentialStore.listCredentials();
      const changedProviderID = after.credentials.find((credential) => {
        const previous = before.credentials.find(
          (entry) => entry.id === credential.id
        );

        return previous?.type !== credential.type;
      })?.id;

      if (changedProviderID) {
        await this.configureProvider({
          directory,
          providerID: changedProviderID,
        });
      } else {
        await this.reloadInstance(directory);
      }

      logger.info("auth-login:launched", { directory });
    } else {
      logger.warn("auth-login:failed", { directory });
    }

    return launched;
  }

  async #validateDirectory(directory: string): Promise<void> {
    await this.#engine.validateDirectory(directory);
  }

  #adapterForDirectory(directory: string) {
    return this.#engine.adapterForDirectory(directory);
  }
}

function matchesCustomProviderConfiguration(
  existing: GlobalProviderConfig | undefined,
  input: OpencodeConfigureCustomProviderInput
): boolean {
  if (
    existing?.npm !== OPENAI_COMPATIBLE_PROVIDER ||
    existing.options?.baseURL?.replace(TRAILING_SLASHES, "") !==
      input.baseURL ||
    existing.name !== input.name ||
    existing.api !== undefined ||
    existing.options?.apiKey !== undefined
  ) {
    return false;
  }

  const existingModels = existing.models;
  return (
    existingModels !== undefined &&
    Object.keys(existingModels).length === input.models.length &&
    input.models.every(({ id, name }) => existingModels[id]?.name === name)
  );
}

function withApiKeySetup(
  catalog: EngineProviderCatalog
): OpencodeProviderCatalog {
  // OpenCode's auth catalog lists plugin methods. Its generic API key flow works without a plugin.
  return {
    providers: catalog.providers.map((provider) => ({
      ...provider,
      apiKeyValidationMayUseModel:
        apiKeyValidationMayUseModel(provider.id) || undefined,
      supportsApiKeySetup: hasApiKeyVerifier(provider.id),
    })),
  };
}
