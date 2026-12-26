import type {
  OpencodeConfigureCustomProviderInput,
  OpencodeConfigureProviderApiKeyInput,
  OpencodeCredentialSummary,
  OpencodeProviderStatus,
} from "@chorus/contracts";
import { useEffect, useState } from "react";
import { providerCatalogInvalidator } from "../provider-catalog-invalidator";
import {
  configureOpenCodeCustomProvider,
  configureOpenCodeProvider,
  configureOpenCodeProviderApiKey,
  fetchConfiguredProviders,
  fetchProviderStatus,
  fetchStoredCredentials,
  providerSettingsLoadErrorMessage,
} from "../settings-client";

function buildProvidersUrl(refreshToken: string): string {
  return `/api/providers?refresh=${refreshToken}`;
}

export function useProviderSettings(isSessionLive: boolean) {
  const [providerStatus, setProviderStatus] = useState<
    OpencodeProviderStatus[]
  >([]);
  const [storedCredentials, setStoredCredentials] = useState<
    OpencodeCredentialSummary[]
  >([]);
  const [configuredProviderIDs, setConfiguredProviderIDs] = useState<string[]>(
    []
  );
  const [providerStatusRefreshTick, setProviderStatusRefreshTick] = useState(0);
  const [authLoginNotice, setAuthLoginNotice] = useState<string | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    if (!isSessionLive) {
      return;
    }

    let isCancelled = false;
    const controller = new AbortController();
    const refreshToken = providerStatusRefreshTick.toString(36);

    async function loadProviderStatus() {
      setIsLoading(true);
      setSettingsError(null);
      try {
        const [providers, credentials, configuredProviders] = await Promise.all(
          [
            fetchProviderStatus(
              buildProvidersUrl(refreshToken),
              controller.signal
            ),
            fetchStoredCredentials(controller.signal),
            fetchConfiguredProviders(controller.signal),
          ]
        );

        if (isCancelled) {
          return;
        }

        setProviderStatus(providers);
        setStoredCredentials(credentials);
        setConfiguredProviderIDs(configuredProviders);
      } catch (error) {
        if (isCancelled) {
          return;
        }
        console.error("Failed to load provider status", error);
        controller.abort();
        setSettingsError(providerSettingsLoadErrorMessage(error));
      } finally {
        if (!isCancelled) {
          setIsLoading(false);
        }
      }
    }

    loadProviderStatus();

    return () => {
      isCancelled = true;
      controller.abort();
    };
  }, [isSessionLive, providerStatusRefreshTick]);

  function refreshProviderStatus() {
    providerCatalogInvalidator.invalidate();
    setProviderStatusRefreshTick((tick) => tick + 1);
  }

  function onProviderConfigured(providerID: string, providerIDs: string[]) {
    setConfiguredProviderIDs(providerIDs);
    setAuthLoginNotice(`Enabled ${providerID} in global OpenCode settings.`);
    setSettingsError(null);
    refreshProviderStatus();
  }

  return {
    authLoginNotice,
    configuredProviderIDs,
    isLoading,
    providerStatusRefreshTick,
    settingsError,
    connectedProviderCount: providerStatus.filter(
      (provider) => provider.connected
    ).length,
    providerStatus,
    onProviderConfigured,
    refreshProviderStatus,
    async configureProviderApiKey(input: OpencodeConfigureProviderApiKeyInput) {
      const result = await configureOpenCodeProviderApiKey(input);
      if (result.kind === "error") {
        return result.message;
      }
      onProviderConfigured(input.providerID, result.providerIDs);
      return null;
    },
    async configureCredentialProvider(providerID: string) {
      try {
        const payload = await configureOpenCodeProvider(providerID);
        if (!payload.configured) {
          setSettingsError(
            "Finish or cancel the provider sign-in before enabling a stored credential."
          );
          return;
        }
        onProviderConfigured(providerID, payload.providerIDs);
      } catch (error) {
        setSettingsError(
          "Could not enable this provider. Check its credentials and retry."
        );
        throw error;
      }
    },
    async configureCustomProvider(input: OpencodeConfigureCustomProviderInput) {
      const result = await configureOpenCodeCustomProvider(input);
      if (result.kind === "error") {
        return result.message;
      }
      onProviderConfigured(input.providerID, result.providerIDs);
      return null;
    },
    storedCredentials,
  };
}
