import { Dialog } from "@base-ui/react/dialog";
import { Tabs } from "@base-ui/react/tabs";
import type { BoardViewMode } from "@chorus/contracts";
import {
  BellIcon,
  BotIcon,
  CheckIcon,
  LaptopIcon,
  MicIcon,
  PanelsTopLeftIcon,
  Settings2Icon,
  XIcon,
} from "lucide-react";
import {
  sharedDropdownContentClass,
  sharedDropdownItemClass,
  sharedDropdownTriggerClass,
} from "@/components/ui/dropdown-aesthetics";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { DeviceAccessPanel } from "@/features/auth/device-access-panel";
import { PushSettings } from "@/features/notifications/push-settings";
import { ProviderSettingsPanel } from "@/features/settings/provider-settings/provider-settings-panel";
import { useProviderSettings } from "@/features/settings/provider-settings/use-provider-settings";
import { isWorkspaceSessionLive } from "@/features/workspace/session-status";
import { useWorkspace } from "@/features/workspace/workspace-context";
import { useVoiceConfig } from "@/hooks/use-voice-config";
import { cn } from "@/lib/utils";

const settingsPanelClass = cn(
  "fixed inset-0 z-[51] m-auto flex h-[min(44rem,calc(100dvh-2rem))] w-[min(64rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-sm border border-white/10 bg-[#0d0d0d] shadow-[0_32px_100px_rgba(0,0,0,0.72)] outline-none",
  "max-md:h-dvh max-md:w-full max-md:max-w-none max-md:rounded-none max-md:border-0"
);
const settingsSelectTriggerClass = cn(
  sharedDropdownTriggerClass,
  "h-8 w-full justify-between text-white/84"
);
const settingsSelectContentClass = sharedDropdownContentClass;
const settingsSelectItemClass = sharedDropdownItemClass;
const DEFAULT_SPEECH_VOICE_VALUE = "__default_speech_voice__";

export type SettingsTab =
  | "devices"
  | "providers"
  | "voice"
  | "workspace"
  | "notifications";

interface SettingsMenuProps {
  onOpenChange(open: boolean): void;
  onTabChange(tab: SettingsTab): void;
  open: boolean;
  selectedTab: SettingsTab;
}

function SettingsMetric({
  label,
  value,
}: {
  label: string;
  value: number | string;
}) {
  return (
    <div className="flex min-w-0 flex-col border border-white/8 bg-white/[0.025] px-2 py-1.5">
      <span className="text-[9px] text-white/32 uppercase tracking-[0.2em]">
        {label}
      </span>
      <span className="mt-1 font-medium text-[12px] text-white/88">
        {value}
      </span>
    </div>
  );
}

function SettingsTabButton({
  icon: Icon,
  label,
  value,
}: {
  icon: typeof BotIcon;
  label: string;
  value: SettingsTab;
}) {
  return (
    <Tabs.Tab
      className="group flex min-h-10 items-center gap-3 rounded-xs px-3 text-left text-[12px] text-white/52 outline-none transition-colors hover:bg-white/[0.04] hover:text-white/82 focus-visible:ring-1 focus-visible:ring-cyan-200/70 data-[active]:bg-white/[0.07] data-[active]:text-white"
      value={value}
    >
      <Icon className="size-4 shrink-0 text-white/40 group-data-[active]:text-cyan-200" />
      <span className="truncate">{label}</span>
    </Tabs.Tab>
  );
}

function SettingsInfoCard({
  label,
  value,
  hint,
}: {
  hint?: string;
  label: string;
  value: string;
}) {
  return (
    <div className="border border-white/8 bg-white/[0.025] px-2.5 py-2">
      <div className="text-[9px] text-white/32 uppercase tracking-[0.18em]">
        {label}
      </div>
      <div className="mt-1 truncate font-medium text-[11px] text-white/88">
        {value}
      </div>
      {hint ? (
        <div className="mt-1 text-[10px] text-white/40 leading-4">{hint}</div>
      ) : null}
    </div>
  );
}

function WorkspaceSettingsPanel({
  boardViewMode,
  onBoardViewModeChange,
}: {
  boardViewMode: BoardViewMode;
  onBoardViewModeChange: (mode: BoardViewMode) => void;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className="font-medium text-[13px] text-white/82">
        Board layout
      </legend>
      <p className="mt-1 text-[11px] text-white/45">
        Choose how boards are arranged across your workspace.
      </p>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <label className="group flex min-h-28 cursor-pointer items-start gap-3 rounded-xs border border-white/10 bg-white/[0.02] p-4 transition-colors hover:border-white/18 hover:bg-white/[0.04] has-checked:border-cyan-200/35 has-checked:bg-cyan-200/[0.04]">
          <input
            checked={boardViewMode === "relaxed"}
            className="mt-0.5 size-4 accent-cyan-200"
            name="board-layout"
            onChange={() => onBoardViewModeChange("relaxed")}
            type="radio"
            value="relaxed"
          />
          <span className="min-w-0 flex-1">
            <span className="flex items-center justify-between gap-3">
              <span className="font-medium text-[12px] text-white/88">
                Relaxed
              </span>
              {boardViewMode === "relaxed" && (
                <CheckIcon className="size-4 text-cyan-200" />
              )}
            </span>
            <span className="mt-1.5 block text-[11px] text-white/46 leading-relaxed">
              Auto-place boards into a clean, non-overlapping grid.
            </span>
          </span>
        </label>
        <label className="group flex min-h-28 cursor-pointer items-start gap-3 rounded-xs border border-white/10 bg-white/[0.02] p-4 transition-colors hover:border-white/18 hover:bg-white/[0.04] has-checked:border-cyan-200/35 has-checked:bg-cyan-200/[0.04]">
          <input
            checked={boardViewMode === "stacked"}
            className="mt-0.5 size-4 accent-cyan-200"
            name="board-layout"
            onChange={() => onBoardViewModeChange("stacked")}
            type="radio"
            value="stacked"
          />
          <span className="min-w-0 flex-1">
            <span className="flex items-center justify-between gap-3">
              <span className="font-medium text-[12px] text-white/88">
                Stacked
              </span>
              {boardViewMode === "stacked" && (
                <CheckIcon className="size-4 text-cyan-200" />
              )}
            </span>
            <span className="mt-1.5 block text-[11px] text-white/46 leading-relaxed">
              Layer boards as a deck while keeping every title bar exposed.
            </span>
          </span>
        </label>
      </div>
    </fieldset>
  );
}

function VoiceSettingsPanel({
  defaultModelId,
  isLoadingVoiceConfig,
  resolvedSpeechVoiceValue,
  selectedSpeechVoiceLabel,
  setSpeechVoiceId,
  voices,
}: {
  defaultModelId: string | null;
  isLoadingVoiceConfig: boolean;
  resolvedSpeechVoiceValue: string;
  selectedSpeechVoiceLabel: string;
  setSpeechVoiceId: (voiceId: string | null) => void;
  voices: Array<{ gender: string; id: string; name: string }>;
}) {
  return (
    <div className="mt-2 flex flex-col gap-2">
      <SettingsInfoCard
        hint="Current playback voice preference in Chorus."
        label="Active voice"
        value={selectedSpeechVoiceLabel}
      />
      <div className="border border-white/8 bg-white/[0.025] px-2.5 py-2">
        <div className="text-[9px] text-white/32 uppercase tracking-[0.18em]">
          Voice
        </div>
        <div className="mt-1">
          {voices.length > 0 ? (
            <Select
              onValueChange={(value) => {
                setSpeechVoiceId(
                  value === DEFAULT_SPEECH_VOICE_VALUE ? null : value
                );
              }}
              value={resolvedSpeechVoiceValue}
            >
              <SelectTrigger className={settingsSelectTriggerClass} size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent
                align="start"
                className={settingsSelectContentClass}
              >
                <SelectItem
                  className={settingsSelectItemClass}
                  value={DEFAULT_SPEECH_VOICE_VALUE}
                >
                  System default
                </SelectItem>
                {voices.map((voice) => (
                  <SelectItem
                    className={settingsSelectItemClass}
                    key={voice.id}
                    value={voice.id}
                  >
                    {voice.name} ({voice.gender})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <div className="border border-white/8 bg-white/[0.03] px-2.5 py-2 text-[10px] text-white/42">
              {isLoadingVoiceConfig
                ? "Loading voice options…"
                : "Voice config is unavailable."}
            </div>
          )}
        </div>
      </div>
      <SettingsInfoCard
        hint="Current model used for microphone transcription."
        label="Speech model"
        value={defaultModelId ?? "Unavailable"}
      />
    </div>
  );
}

export function SettingsMenu({
  onOpenChange,
  onTabChange,
  open,
  selectedTab: settingsTab,
}: SettingsMenuProps) {
  const { preferences, sessionStatus, setBoardViewMode, setSpeechVoiceId } =
    useWorkspace();
  const {
    defaultModelId,
    defaultVoiceId,
    isLoading: isLoadingVoiceConfig,
    voices,
  } = useVoiceConfig();

  const {
    authLoginNotice,
    configuredProviderIDs,
    connectedProviderCount,
    configureCredentialProvider,
    configureProviderApiKey,
    isLoading: isLoadingProviderStatus,
    onProviderConfigured,
    openOpencodeAuthLogin,
    openOpencodeModels,
    providerStatus,
    providerStatusRefreshTick,
    refreshProviderStatus,
    settingsError,
    storedCredentials,
  } = useProviderSettings(isWorkspaceSessionLive(sessionStatus));
  const selectedSpeechVoiceId =
    preferences.speechVoiceId ?? defaultVoiceId ?? null;
  const resolvedSpeechVoiceValue =
    selectedSpeechVoiceId &&
    voices.some((voice) => voice.id === selectedSpeechVoiceId)
      ? selectedSpeechVoiceId
      : DEFAULT_SPEECH_VOICE_VALUE;
  const selectedSpeechVoiceLabel =
    voices.find((voice) => voice.id === selectedSpeechVoiceId)?.name ??
    voices.find((voice) => voice.id === defaultVoiceId)?.name ??
    selectedSpeechVoiceId ??
    "System default";
  const settingsDescriptionByTab = {
    devices: "Connect a phone or another browser",
    notifications: "Alerts for agent permissions and questions",
    providers: "Connect providers and choose a model for new runs",
    voice: "Microphone and speech preferences",
    workspace: "Choose how boards appear on your workspace",
  };
  const settingsTitleByTab = {
    devices: "Devices",
    notifications: "Notifications",
    providers: "Models & Providers",
    voice: "Voice & Speech",
    workspace: "Workspace",
  };
  let settingsContent: React.ReactNode;
  if (settingsTab === "providers") {
    settingsContent = (
      <ProviderSettingsPanel
        authLoginNotice={authLoginNotice}
        catalogRefreshToken={providerStatusRefreshTick}
        configuredProviderIDs={configuredProviderIDs}
        connectedProviderCount={connectedProviderCount}
        isLoading={isLoadingProviderStatus}
        onConfigureApiKey={configureProviderApiKey}
        onConfigureCredentialProvider={configureCredentialProvider}
        onOpenOpencodeAuthLogin={openOpencodeAuthLogin}
        onOpenOpencodeModels={openOpencodeModels}
        onProviderConfigured={onProviderConfigured}
        onRefreshProviderStatus={refreshProviderStatus}
        providerStatus={providerStatus}
        settingsError={settingsError}
        storedCredentials={storedCredentials}
      />
    );
  } else if (settingsTab === "voice") {
    settingsContent = (
      <VoiceSettingsPanel
        defaultModelId={defaultModelId}
        isLoadingVoiceConfig={isLoadingVoiceConfig}
        resolvedSpeechVoiceValue={resolvedSpeechVoiceValue}
        selectedSpeechVoiceLabel={selectedSpeechVoiceLabel}
        setSpeechVoiceId={setSpeechVoiceId}
        voices={voices}
      />
    );
  } else if (settingsTab === "workspace") {
    settingsContent = (
      <WorkspaceSettingsPanel
        boardViewMode={preferences.boardViewMode}
        onBoardViewModeChange={setBoardViewMode}
      />
    );
  } else if (settingsTab === "notifications") {
    settingsContent = <PushSettings />;
  } else {
    settingsContent = <DeviceAccessPanel />;
  }

  function changeTab(value: unknown) {
    if (
      value === "providers" ||
      value === "voice" ||
      value === "devices" ||
      value === "workspace" ||
      value === "notifications"
    ) {
      onTabChange(value);
    }
  }

  return (
    <Dialog.Root onOpenChange={onOpenChange} open={open}>
      <Dialog.Trigger
        aria-label="Settings"
        className="group relative flex h-12 w-12 items-center justify-center text-zinc-300 transition duration-300 hover:text-white"
      >
        <div className="absolute inset-[5px] rounded-none border border-white/8 bg-zinc-900/80 transition duration-300 group-hover:border-cyan-300/18 group-hover:bg-zinc-900" />
        <Settings2Icon className="relative z-10 size-4 transition duration-300 group-hover:rotate-45" />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/65 opacity-0 transition-opacity duration-200 data-[open]:opacity-100 motion-reduce:transition-none" />
        <Dialog.Popup className={settingsPanelClass}>
          <div className="flex h-14 shrink-0 items-center justify-between border-white/8 border-b px-5 sm:px-6">
            <Dialog.Title className="font-medium text-[14px] text-white/90">
              Settings
            </Dialog.Title>
            <Dialog.Description className="sr-only">
              Configure providers, workspace layout, voice, notifications, and
              device access.
            </Dialog.Description>
            <Dialog.Close
              aria-label="Close settings"
              className="flex size-9 items-center justify-center rounded-xs text-white/48 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-cyan-200"
            >
              <XIcon className="size-4" />
            </Dialog.Close>
          </div>
          <Tabs.Root
            className="grid min-h-0 flex-1 grid-cols-[12rem_minmax(0,1fr)] max-sm:grid-cols-1 max-sm:grid-rows-[auto_minmax(0,1fr)]"
            onValueChange={changeTab}
            orientation="vertical"
            value={settingsTab}
          >
            <Tabs.List className="flex flex-col gap-1 border-white/8 border-r p-3 max-sm:flex-row max-sm:overflow-x-auto max-sm:border-r-0 max-sm:border-b max-sm:p-2">
              <SettingsTabButton
                icon={BotIcon}
                label="Models & Providers"
                value="providers"
              />
              <SettingsTabButton
                icon={PanelsTopLeftIcon}
                label="Workspace"
                value="workspace"
              />
              <SettingsTabButton
                icon={MicIcon}
                label="Voice & Speech"
                value="voice"
              />
              <SettingsTabButton
                icon={BellIcon}
                label="Notifications"
                value="notifications"
              />
              <SettingsTabButton
                icon={LaptopIcon}
                label="Devices"
                value="devices"
              />
            </Tabs.List>
            <div className="flex min-h-0 min-w-0 flex-col">
              <div className="shrink-0 border-white/6 border-b px-5 py-4 sm:px-7">
                <h2 className="font-medium text-[17px] text-white/94">
                  {settingsTitleByTab[settingsTab]}
                </h2>
                <p className="mt-1 text-[12px] text-white/48">
                  {settingsDescriptionByTab[settingsTab]}
                </p>
              </div>
              <Tabs.Panel
                className="min-h-0 flex-1 overflow-y-auto px-5 py-4 outline-none sm:px-7 sm:py-5"
                value={settingsTab}
              >
                {settingsTab === "providers" && (
                  <div className="mb-4 grid grid-cols-3 gap-2">
                    <SettingsMetric
                      label="Authenticated"
                      value={settingsError ? "—" : connectedProviderCount}
                    />
                    <SettingsMetric
                      label="Providers"
                      value={settingsError ? "—" : providerStatus.length}
                    />
                    <SettingsMetric
                      label="Stored"
                      value={settingsError ? "—" : storedCredentials.length}
                    />
                  </div>
                )}
                {settingsContent}
              </Tabs.Panel>
            </div>
          </Tabs.Root>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
