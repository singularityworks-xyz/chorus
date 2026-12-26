import type { OpencodeConfigureProviderApiKeyInput } from "@chorus/contracts";
import { EyeIcon, EyeOffIcon, LoaderCircleIcon } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { fetchOpenCodeProviderApiKey } from "../settings-client";

const inputClass =
  "ph-no-capture h-8 min-w-0 flex-1 border border-white/12 bg-black/20 px-2 text-sm text-white/90 outline-none placeholder:text-white/40 focus:border-cyan-300/60";
const actionClass =
  "flex h-8 shrink-0 items-center gap-1.5 border border-cyan-400/20 bg-cyan-400/[0.07] px-2 text-[10px] text-cyan-100 hover:bg-cyan-400/[0.14] disabled:opacity-50";

type RevealedKey =
  | { kind: "hidden" | "loading" | "error" | "missing" }
  | { kind: "visible"; key: string };

export function SavedProviderApiKey({ providerID }: { providerID: string }) {
  const [state, setState] = useState<RevealedKey>({ kind: "hidden" });
  const pending = useRef<AbortController | null>(null);

  useEffect(() => () => pending.current?.abort(), []);

  async function toggleVisibility() {
    if (state.kind === "visible") {
      setState({ kind: "hidden" });
      return;
    }

    const controller = new AbortController();
    pending.current = controller;
    setState({ kind: "loading" });
    try {
      const key = await fetchOpenCodeProviderApiKey(
        providerID,
        controller.signal
      );
      if (!controller.signal.aborted) {
        setState(key ? { kind: "visible", key } : { kind: "missing" });
      }
    } catch {
      if (!controller.signal.aborted) {
        setState({ kind: "error" });
      }
    }
  }

  const visible = state.kind === "visible";
  const VisibilityIcon = visible ? EyeOffIcon : EyeIcon;
  const buttonLabel = visible ? "Hide API key" : "Reveal API key";
  return (
    <div className="space-y-1.5">
      <div className="text-[11px] text-white/68">Saved API key</div>
      <div className="flex items-center gap-1.5">
        <input
          aria-label="Saved API key"
          className={inputClass}
          readOnly
          type={visible ? "text" : "password"}
          value={visible ? state.key : "••••••••"}
        />
        <button
          aria-label={buttonLabel}
          className={actionClass}
          disabled={state.kind === "loading"}
          onClick={toggleVisibility}
          title={buttonLabel}
          type="button"
        >
          {state.kind === "loading" ? (
            <LoaderCircleIcon aria-hidden className="size-3.5 animate-spin" />
          ) : (
            <VisibilityIcon aria-hidden className="size-3.5" />
          )}
        </button>
      </div>
      {state.kind === "error" ? (
        <p className="text-[11px] text-rose-200" role="alert">
          Could not read the saved API key. Try again.
        </p>
      ) : null}
      {state.kind === "missing" ? (
        <p className="text-[11px] text-white/60" role="status">
          No API key is saved for this provider.
        </p>
      ) : null}
    </div>
  );
}

export function ConfigureProviderApiKey({
  mayUseModel,
  onConfigure,
  providerID,
}: {
  mayUseModel?: boolean;
  onConfigure: (
    input: OpencodeConfigureProviderApiKeyInput
  ) => Promise<string | null>;
  providerID: string;
}) {
  const [key, setKey] = useState("");
  const [state, setState] = useState<
    { kind: "idle" | "validating" } | { kind: "error"; message: string }
  >({ kind: "idle" });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state.kind === "validating" || !key.trim()) {
      return;
    }
    setState({ kind: "validating" });
    const error = await onConfigure({ providerID, key });
    if (error) {
      setState({ kind: "error", message: error });
    } else {
      setKey("");
      setState({ kind: "idle" });
    }
  }

  const validating = state.kind === "validating";
  return (
    <form className="space-y-1.5" onSubmit={submit}>
      <div className="flex items-center gap-1.5">
        <input
          aria-label="API key"
          autoComplete="off"
          className={inputClass}
          disabled={validating}
          maxLength={4096}
          onChange={(event) => {
            setKey(event.target.value);
            setState({ kind: "idle" });
          }}
          placeholder="API key"
          type="password"
          value={key}
        />
        <button
          className={actionClass}
          disabled={validating || !key.trim()}
          type="submit"
        >
          {validating ? "Validating…" : "Configure"}
        </button>
      </div>
      {mayUseModel ? (
        <p className="text-[11px] text-white/60">
          Key validation may send a short test prompt and incur a provider
          charge.
        </p>
      ) : null}
      {state.kind === "error" ? (
        <p className="text-[11px] text-rose-200" role="alert">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
