import {
  isLocalHttpOrigin,
  type OpencodeConfigureProviderApiKeyInput,
  type OpencodeCredentialSummary,
  type OpencodeProviderStatus,
} from "@chorus/contracts";
import {
  CheckCircle2Icon,
  CpuIcon,
  PlugZapIcon,
  SearchIcon,
} from "lucide-react";
import { useState } from "react";
import { GlobalModelSettings } from "@/features/settings/global-model-settings";
import {
  ConfigureProviderApiKey,
  SavedProviderApiKey,
} from "./provider-api-key-controls";
import { ProviderOauthSettings } from "./provider-oauth-settings";
import {
  ProviderStatusRow,
  SettingsActionItem,
  StoredCredentialRow,
} from "./provider-settings-rows";

export function ProviderSettingsPanel({
  authLoginNotice,
  configuredProviderIDs,
  connectedProviderCount,
  isLoading,
  catalogRefreshToken,
  providerStatus,
  settingsError,
  storedCredentials,
  onConfigureApiKey,
  onConfigureCredentialProvider,
  onProviderConfigured,
  onOpenOpencodeAuthLogin,
  onOpenOpencodeModels,
  onRefreshProviderStatus,
}: {
  authLoginNotice: string | null;
  configuredProviderIDs: string[];
  connectedProviderCount: number;
  isLoading: boolean;
  catalogRefreshToken: number;
  onConfigureApiKey: (
    input: OpencodeConfigureProviderApiKeyInput
  ) => Promise<string | null>;
  onConfigureCredentialProvider: (providerID: string) => Promise<void>;
  onProviderConfigured: (providerID: string, providerIDs: string[]) => void;
  onOpenOpencodeAuthLogin: () => Promise<void>;
  onOpenOpencodeModels: () => Promise<void>;
  onRefreshProviderStatus: () => void;
  providerStatus: OpencodeProviderStatus[];
  settingsError: string | null;
  storedCredentials: OpencodeCredentialSummary[];
}) {
  const [search, setSearch] = useState("");
  const [expandedProviderID, setExpandedProviderID] = useState<string | null>(
    null
  );
  const query = search.trim().toLowerCase();
  const matchingProviders = providerStatus.filter(
    ({ id, name }) =>
      id.toLowerCase().includes(query) || name.toLowerCase().includes(query)
  );
  const storedApiProviderIDs = new Set(
    storedCredentials.filter(({ type }) => type === "api").map(({ id }) => id)
  );
  const canManageCredentials =
    typeof window !== "undefined" && isLocalHttpOrigin(window.location.origin);

  return (
    <>
      {!(isLoading || settingsError) && connectedProviderCount === 0 ? (
        <div className="mt-2 border border-amber-400/12 bg-amber-400/[0.08] px-2.5 py-2 text-[10px] text-amber-100/78 leading-4">
          No providers are authenticated yet. Enable a stored credential or
          authenticate a provider here.
        </div>
      ) : null}
      {settingsError ? (
        <div
          className="mt-2 flex items-start justify-between gap-2 border border-rose-400/15 bg-rose-400/[0.06] px-2.5 py-2"
          role="alert"
        >
          <span className="text-[10px] text-rose-100/85 leading-4">
            {settingsError}
          </span>
          <button
            className="shrink-0 text-[10px] text-rose-100 underline underline-offset-2"
            onClick={onRefreshProviderStatus}
            type="button"
          >
            Retry
          </button>
        </div>
      ) : null}
      {authLoginNotice ? (
        <div className="mt-2 border border-cyan-400/12 bg-cyan-400/[0.07] px-2.5 py-2 text-[10px] text-cyan-100/78 leading-4">
          {authLoginNotice}
        </div>
      ) : null}
      <div className="mt-2">
        <div className="px-1 text-[10px] text-white/32 uppercase tracking-[0.2em]">
          Providers
        </div>
        <div className="mt-1 flex h-8 items-center gap-2 border border-white/8 bg-white/[0.025] px-2.5 text-white/48 focus-within:border-cyan-300/60">
          <SearchIcon aria-hidden className="size-3.5 shrink-0" />
          <input
            aria-label="Search providers"
            className="min-w-0 flex-1 bg-transparent text-sm text-white outline-none placeholder:text-white/42"
            onChange={(event) => {
              setSearch(event.target.value);
              setExpandedProviderID(null);
            }}
            placeholder="Search providers"
            type="search"
            value={search}
          />
        </div>
        <div className="mt-1 flex max-h-52 flex-col gap-1 overflow-y-auto pr-0.5">
          {isLoading ? (
            <div
              aria-live="polite"
              className="border border-white/8 bg-white/[0.025] px-2.5 py-2 text-[10px] text-white/42"
            >
              Loading provider status…
            </div>
          ) : null}
          {!(isLoading || settingsError) && matchingProviders.length === 0 ? (
            <div
              className="border border-white/8 bg-white/[0.025] px-2.5 py-2 text-[10px] text-white/42"
              role="status"
            >
              {providerStatus.length === 0
                ? "No providers are currently loaded."
                : "No matching providers."}
            </div>
          ) : null}
          {isLoading
            ? null
            : matchingProviders.map((provider) => (
                <ProviderStatusRow
                  expanded={provider.id === expandedProviderID}
                  key={provider.id}
                  onToggle={() =>
                    setExpandedProviderID((current) =>
                      current === provider.id ? null : provider.id
                    )
                  }
                  provider={provider}
                >
                  <ProviderDetails
                    canManageCredentials={canManageCredentials}
                    hasStoredApiKey={storedApiProviderIDs.has(provider.id)}
                    onConfigureApiKey={onConfigureApiKey}
                    onOauthConfigured={(providerIDs) =>
                      onProviderConfigured(provider.id, providerIDs)
                    }
                    provider={provider}
                  />
                </ProviderStatusRow>
              ))}
        </div>
      </div>
      <GlobalModelSettings key={catalogRefreshToken} />
      {storedCredentials.length > 0 ? (
        <div className="mt-2 border-white/6 border-t pt-2">
          <div className="px-1 text-[10px] text-white/32 uppercase tracking-[0.2em]">
            Stored Credentials
          </div>
          <div className="mt-1 flex max-h-44 flex-col gap-1 overflow-y-auto pr-0.5">
            {storedCredentials.map((credential) => (
              <StoredCredentialRow
                credential={credential}
                enabled={configuredProviderIDs.includes(credential.id)}
                key={credential.id}
                onEnable={() => {
                  onConfigureCredentialProvider(credential.id).catch(
                    (error) => {
                      console.error(
                        "Failed to configure stored credential",
                        error
                      );
                    }
                  );
                }}
              />
            ))}
          </div>
        </div>
      ) : null}
      <div className="mt-2 border-white/6 border-t pt-2">
        <div className="px-1 text-[10px] text-white/32 uppercase tracking-[0.2em]">
          Actions
        </div>
        <div className="mt-1 flex flex-col gap-1">
          <SettingsActionItem
            onClick={() => {
              onOpenOpencodeModels().catch((error) => {
                console.error("Failed to open OpenCode models", error);
              });
            }}
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center border border-white/8 bg-white/[0.03] text-white/62">
              <CpuIcon className="size-3.5" />
            </span>
            <div className="flex min-w-0 flex-col">
              <span className="text-[11px] uppercase tracking-[0.08em]">
                Open model selector
              </span>
              <span className="truncate text-[10px] text-white/40">
                Configure models for every board
              </span>
            </div>
          </SettingsActionItem>
          <SettingsActionItem
            onClick={() => {
              onOpenOpencodeAuthLogin().catch((error) => {
                console.error("Failed to launch auth login", error);
              });
            }}
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center border border-white/8 bg-white/[0.03] text-white/62">
              <PlugZapIcon className="size-3.5" />
            </span>
            <div className="flex min-w-0 flex-col">
              <span className="text-[11px] uppercase tracking-[0.08em]">
                Launch auth login
              </span>
              <span className="truncate text-[10px] text-white/40">
                Authenticate a provider for every board
              </span>
            </div>
          </SettingsActionItem>
          <SettingsActionItem onClick={onRefreshProviderStatus}>
            <span className="flex h-8 w-8 shrink-0 items-center justify-center border border-white/8 bg-white/[0.03] text-white/62">
              <CheckCircle2Icon className="size-3.5" />
            </span>
            <div className="flex min-w-0 flex-col">
              <span className="text-[11px] uppercase tracking-[0.08em]">
                Refresh provider status
              </span>
              <span className="truncate text-[10px] text-white/40">
                Recheck connections and available models
              </span>
            </div>
          </SettingsActionItem>
        </div>
      </div>
    </>
  );
}

function ProviderDetails({
  canManageCredentials,
  hasStoredApiKey,
  onConfigureApiKey,
  onOauthConfigured,
  provider,
}: {
  canManageCredentials: boolean;
  hasStoredApiKey: boolean;
  onConfigureApiKey: (
    input: OpencodeConfigureProviderApiKeyInput
  ) => Promise<string | null>;
  onOauthConfigured: (providerIDs: string[]) => void;
  provider: OpencodeProviderStatus;
}) {
  const [useAccount, setUseAccount] = useState(false);
  if (provider.connected) {
    if (hasStoredApiKey && canManageCredentials) {
      return <SavedProviderApiKey providerID={provider.id} />;
    }
    return (
      <p className="text-[11px] text-white/60">
        {hasStoredApiKey
          ? "Open Chorus on the host to reveal API keys."
          : "No API key is saved for this provider."}
      </p>
    );
  }

  const { supportsApiKeySetup, supportsOauth } = provider;
  if (!(supportsApiKeySetup || supportsOauth)) {
    return (
      <p className="text-[11px] text-white/60">
        This provider needs additional setup in OpenCode.
      </p>
    );
  }
  if (!canManageCredentials) {
    return (
      <p className="text-[11px] text-white/60">
        Open Chorus on the host to connect this provider.
      </p>
    );
  }

  const showOauth = !supportsApiKeySetup || useAccount;
  return (
    <div className="space-y-2 text-[11px] text-white/70">
      {showOauth ? (
        <ProviderOauthSettings
          onConfigured={onOauthConfigured}
          providerID={provider.id}
        />
      ) : (
        <ConfigureProviderApiKey
          mayUseModel={provider.apiKeyValidationMayUseModel}
          onConfigure={onConfigureApiKey}
          providerID={provider.id}
        />
      )}
      {supportsOauth && supportsApiKeySetup ? (
        <button
          className="text-cyan-100/85 underline underline-offset-2 hover:text-cyan-50"
          onClick={() => setUseAccount(!useAccount)}
          type="button"
        >
          {showOauth ? "Use an API key" : "I don’t have an API key"}
        </button>
      ) : null}
    </div>
  );
}
