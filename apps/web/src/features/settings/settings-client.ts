import {
  type OpencodeConfigureCustomProviderInput,
  type OpencodeConfigureProviderApiKeyInput,
  opencodeConfiguredProviderCatalogSchema,
  opencodeConfigureProviderResponseSchema,
  opencodeCredentialCatalogSchema,
  opencodeModelCatalogSchema,
  opencodeProviderApiKeyResponseSchema,
  opencodeProviderCatalogSchema,
} from "@chorus/contracts";

const SETTINGS_REQUEST_TIMEOUT_MS = 10_000;

function settingsRequestSignal(signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(SETTINGS_REQUEST_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export function providerSettingsLoadErrorMessage(error: unknown) {
  if (error instanceof Error && error.name === "TimeoutError") {
    return "Loading provider settings timed out. Retry.";
  }
  return "Could not load provider settings. Check the engine connection and retry.";
}

export function modelSettingsLoadErrorMessage(error: unknown) {
  if (error instanceof Error && error.name === "TimeoutError") {
    return "Loading available models timed out. Retry.";
  }
  return "Could not load available models. Check the engine connection and retry.";
}

export async function fetchProviderStatus(url: string, signal?: AbortSignal) {
  const response = await fetch(url, {
    cache: "no-store",
    signal: settingsRequestSignal(signal),
  });

  if (!response.ok) {
    throw new Error(`provider_status_http_${String(response.status)}`);
  }

  return opencodeProviderCatalogSchema.parse(await response.json()).providers;
}

export async function fetchStoredCredentials(signal?: AbortSignal) {
  const response = await fetch("/api/opencode/auth-credentials", {
    cache: "no-store",
    signal: settingsRequestSignal(signal),
  });

  if (!response.ok) {
    throw new Error(`provider_credentials_http_${String(response.status)}`);
  }

  return opencodeCredentialCatalogSchema.parse(await response.json())
    .credentials;
}

export async function fetchConfiguredProviders(signal?: AbortSignal) {
  const response = await fetch("/api/opencode/configured-providers", {
    cache: "no-store",
    signal: settingsRequestSignal(signal),
  });

  if (!response.ok) {
    throw new Error(`configured_providers_http_${String(response.status)}`);
  }

  return opencodeConfiguredProviderCatalogSchema.parse(await response.json())
    .providerIDs;
}

export async function configureOpenCodeProvider(providerID: string) {
  const response = await fetch("/api/opencode/configure-provider", {
    method: "POST",
    headers: {
      "content-type": "application/json",
    },
    body: JSON.stringify({ providerID }),
    signal: settingsRequestSignal(),
  });

  if (!response.ok) {
    throw new Error(`provider_configure_http_${String(response.status)}`);
  }

  return opencodeConfigureProviderResponseSchema.parse(await response.json());
}

export function configureOpenCodeProviderApiKey(
  input: OpencodeConfigureProviderApiKeyInput
) {
  return configureLocalProvider(
    "/api/opencode/configure-provider-api-key",
    input,
    apiKeySetupErrorMessage
  );
}

export function configureOpenCodeCustomProvider(
  input: OpencodeConfigureCustomProviderInput
) {
  return configureLocalProvider(
    "/api/opencode/configure-custom-provider",
    input,
    customProviderErrorMessage
  );
}

async function configureLocalProvider(
  path: string,
  input:
    | OpencodeConfigureProviderApiKeyInput
    | OpencodeConfigureCustomProviderInput,
  errorMessage: (code?: unknown) => string
) {
  try {
    const response = await postLocalProviderAction(
      path,
      input,
      AbortSignal.timeout(30_000)
    );
    const payload: unknown = await response.json();
    if (!response.ok) {
      const code =
        payload && typeof payload === "object" && "code" in payload
          ? payload.code
          : undefined;
      return { kind: "error", message: errorMessage(code) } as const;
    }
    const parsed = opencodeConfigureProviderResponseSchema.safeParse(payload);
    if (parsed.success && parsed.data.configured) {
      return {
        kind: "configured",
        providerIDs: parsed.data.providerIDs,
      } as const;
    }
  } catch {
    return { kind: "error", message: errorMessage() } as const;
  }
  return { kind: "error", message: errorMessage() } as const;
}

function apiKeySetupErrorMessage(code?: unknown): string {
  switch (code) {
    case "provider_api_key_invalid":
      return "The provider rejected this API key. Check it and try again.";
    case "provider_api_key_validation_unavailable":
      return "Could not verify the API key with the provider. Try again.";
    case "provider_api_key_setup_unsupported":
      return "Authenticate this provider through OpenCode.";
    case "provider_auth_in_progress":
      return "A provider sign-in is in progress. Finish it and try again.";
    case "local_provider_request_required":
      return "Open Chorus on the host to configure API keys.";
    default:
      return "Could not save and enable this provider. Try again.";
  }
}

export async function fetchOpenCodeProviderApiKey(
  providerID: string,
  signal: AbortSignal
) {
  const response = await postLocalProviderAction(
    "/api/opencode/provider-api-key",
    { providerID },
    signal
  );
  if (!response.ok) {
    throw new Error("Could not read the saved API key. Try again.");
  }
  const result = opencodeProviderApiKeyResponseSchema.parse(
    await response.json()
  );
  if (result.providerID !== providerID) {
    throw new Error("Could not read the saved API key. Try again.");
  }
  return result.key;
}

export function postLocalProviderAction(
  path: string,
  input: object,
  signal?: AbortSignal
) {
  return fetch(path, {
    body: JSON.stringify(input),
    cache: "no-store",
    headers: { "content-type": "application/json" },
    method: "POST",
    signal: signal ?? settingsRequestSignal(),
  });
}

function customProviderErrorMessage(code?: unknown): string {
  switch (code) {
    case "custom_provider_id_in_use":
      return "That provider ID is already in use. Choose a different ID for this endpoint.";
    case "custom_provider_validation_unavailable":
      return "Could not verify the key. Check that /models rejects invalid keys. If the provider needs no authentication, leave the key blank.";
    case "local_provider_request_required":
      return "Open Chorus on the host to configure custom endpoints.";
    case "provider_api_key_invalid":
    case "provider_auth_in_progress":
      return apiKeySetupErrorMessage(code);
    default:
      return "Could not save the custom endpoint. Try again.";
  }
}

export async function fetchGlobalModelCatalog(
  signal: AbortSignal,
  refreshKey: number
) {
  const refreshQuery = refreshKey > 0 ? `?refresh=${refreshKey}` : "";
  const response = await fetch(`/api/models${refreshQuery}`, {
    cache: "no-store",
    signal: settingsRequestSignal(signal),
  });
  if (!response.ok) {
    throw new Error("model_catalog_unavailable");
  }
  return opencodeModelCatalogSchema.parse(await response.json());
}
