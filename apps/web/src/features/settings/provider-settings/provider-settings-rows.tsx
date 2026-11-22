import type {
  OpencodeCredentialSummary,
  OpencodeProviderStatus,
} from "@chorus/contracts";
import { ChevronDownIcon } from "lucide-react";
import Image from "next/image";
import { type ReactNode, useId, useState } from "react";
import {
  getProviderIconData,
  hasDedicatedProviderIconData,
} from "@/components/icons";
import { cn } from "@/lib/utils";

type ProviderLogoState = "brand" | "catalog" | "missing";

const SIMPLE_ICON_SLUGS = new Map([["opencode", "opencode"]]);

const SIMPLE_ICON_DARK_COLORS = new Map([["opencode", "ffffff"]]);

const LOBEHUB_PROVIDER_ALIASES = new Map([["302ai", "ai302"]]);

const LOBEHUB_ICONS_VERSION = "1.105.0";
const SIMPLE_ICON_SOURCE_SLUG_REGEX = /\/icons\/([^/]+)\.svg$/;

function ProviderMark({
  providerID,
  providerName,
  className,
}: {
  className?: string;
  providerID?: string;
  providerName?: string;
}) {
  const [logoState, setLogoState] = useState<ProviderLogoState>("brand");
  const initials = (providerName?.trim() || providerID?.trim() || "?")
    .slice(0, 2)
    .toUpperCase();
  if (!(providerID && logoState !== "missing")) {
    return (
      <span
        aria-hidden="true"
        className={cn(
          "font-semibold text-[9px] text-white/72 uppercase leading-none",
          className
        )}
      >
        {initials}
      </span>
    );
  }
  const simpleIconSlug = getSimpleIconSlug(providerID, providerName);
  const src = getProviderLogoURL({
    logoState,
    providerID,
    providerName,
    simpleIconSlug,
  });
  return (
    <Image
      alt=""
      className={cn(
        "size-5 object-contain",
        logoState === "catalog" && "brightness-0 invert",
        className
      )}
      decoding="async"
      height={20}
      loading="lazy"
      onError={() =>
        setLogoState((state) => (state === "brand" ? "catalog" : "missing"))
      }
      referrerPolicy="no-referrer"
      src={src}
      unoptimized
      width={20}
    />
  );
}

function getSimpleIconSlug(providerID: string, providerName?: string) {
  const iconData = hasDedicatedProviderIconData(providerID, providerName)
    ? getProviderIconData(providerID, providerName)
    : null;
  const sourceSlug = iconData?.source.match(SIMPLE_ICON_SOURCE_SLUG_REGEX)?.[1];
  if (sourceSlug) {
    return sourceSlug;
  }

  const normalizedID = normalizeProviderLogoSlug(providerID);
  const normalizedIconName = iconData
    ? normalizeProviderLogoSlug(iconData.name)
    : "";
  return (
    SIMPLE_ICON_SLUGS.get(normalizedID) ??
    SIMPLE_ICON_SLUGS.get(normalizedIconName)
  );
}

function getProviderLogoURL({
  logoState,
  providerID,
  providerName,
  simpleIconSlug,
}: {
  logoState: Exclude<ProviderLogoState, "missing">;
  providerID: string;
  providerName?: string;
  simpleIconSlug?: string;
}) {
  if (logoState === "catalog") {
    return `https://models.dev/logos/${encodeURIComponent(providerID)}.svg`;
  }

  if (simpleIconSlug) {
    const darkColor = SIMPLE_ICON_DARK_COLORS.get(simpleIconSlug);
    return `https://cdn.simpleicons.org/${simpleIconSlug}${darkColor ? `/${darkColor}` : ""}`;
  }

  const iconSlug = getLobeHubIconSlug(providerID, providerName);
  return `https://unpkg.com/@lobehub/icons-static-svg@${LOBEHUB_ICONS_VERSION}/icons/${iconSlug}-color.svg`;
}

function getLobeHubIconSlug(providerID: string, providerName?: string) {
  const iconData = hasDedicatedProviderIconData(providerID, providerName)
    ? getProviderIconData(providerID, providerName)
    : null;
  const normalizedID = normalizeProviderLogoSlug(providerID);
  const normalizedIconName = iconData
    ? normalizeProviderLogoSlug(iconData.name)
    : "";
  return (
    LOBEHUB_PROVIDER_ALIASES.get(normalizedID) ??
    LOBEHUB_PROVIDER_ALIASES.get(normalizedIconName) ??
    (normalizedIconName || normalizedID)
  );
}

function normalizeProviderLogoSlug(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function ProviderStatusRow({
  children,
  expanded,
  onToggle,
  provider,
}: {
  children: ReactNode;
  expanded: boolean;
  onToggle: () => void;
  provider: OpencodeProviderStatus;
}) {
  const detailsID = useId();
  return (
    <div className="border border-white/8 bg-white/[0.025]">
      <button
        aria-controls={expanded ? detailsID : undefined}
        aria-expanded={expanded}
        className="flex w-full items-center gap-2.5 px-2.5 py-2 text-left hover:bg-white/[0.04] focus-visible:outline-cyan-300/60"
        onClick={onToggle}
        type="button"
      >
        <span className="flex h-8 w-8 shrink-0 items-center justify-center border border-white/8 bg-white/[0.03] text-white/70">
          <ProviderMark providerID={provider.id} providerName={provider.name} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="truncate font-medium text-[11px] text-white/88 uppercase tracking-[0.08em]">
              {provider.name}
            </span>
            <span
              className={cn(
                "shrink-0 border px-1.5 py-0.5 text-[9px] uppercase tracking-[0.18em]",
                provider.connected
                  ? "border-emerald-400/18 bg-emerald-400/[0.08] text-emerald-200/78"
                  : "border-white/8 bg-white/[0.04] text-white/38"
              )}
            >
              {provider.connected ? "Authenticated" : "Not authenticated"}
            </span>
          </div>
          <div className="mt-1 truncate text-[10px] text-white/42">
            {provider.modelCount} models
            {provider.supportsOauth ? " · OAuth" : ""}
            {provider.supportsApi || provider.supportsApiKeySetup
              ? " · API key"
              : ""}
          </div>
        </div>
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 text-white/50",
            expanded && "rotate-180"
          )}
        />
      </button>
      {expanded ? (
        <div className="border-white/8 border-t px-2.5 py-2" id={detailsID}>
          {children}
        </div>
      ) : null}
    </div>
  );
}

export function StoredCredentialRow({
  credential,
  enabled,
  onEnable,
}: {
  credential: OpencodeCredentialSummary;
  enabled: boolean;
  onEnable: () => void;
}) {
  return (
    <button
      className="flex w-full items-center gap-2.5 border border-white/8 bg-white/[0.025] px-2.5 py-2 text-left transition-colors hover:border-white/12 hover:bg-white/[0.05] disabled:cursor-default disabled:opacity-70"
      disabled={enabled}
      onClick={onEnable}
      type="button"
    >
      <span className="flex h-8 w-8 shrink-0 items-center justify-center border border-white/8 bg-white/[0.03] text-white/70">
        <ProviderMark providerID={credential.id} providerName={credential.id} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium text-[11px] text-white/88 uppercase tracking-[0.08em]">
          {credential.id}
        </div>
        <div className="mt-1 truncate text-[10px] text-white/42">
          {credential.type}
          {enabled ? " · enabled globally" : ""}
        </div>
      </div>
      <span
        className={cn(
          "shrink-0 border px-1.5 py-0.5 text-[9px] uppercase tracking-[0.18em]",
          enabled
            ? "border-emerald-400/18 bg-emerald-400/[0.08] text-emerald-200/78"
            : "border-cyan-400/18 bg-cyan-400/[0.07] text-cyan-100/78"
        )}
      >
        {enabled ? "Enabled" : "Enable"}
      </span>
    </button>
  );
}

export function SettingsActionItem({
  children,
  className,
  ...props
}: React.ComponentProps<"button">) {
  return (
    <button
      className={cn(
        "flex cursor-pointer items-center gap-2.5 rounded-xs border border-white/8 bg-white/[0.02] px-2.5 py-2 text-left text-white/82 transition-colors hover:bg-white/[0.06] focus-visible:outline-cyan-300/60 disabled:opacity-35",
        className
      )}
      type="button"
      {...props}
    >
      {children}
    </button>
  );
}
