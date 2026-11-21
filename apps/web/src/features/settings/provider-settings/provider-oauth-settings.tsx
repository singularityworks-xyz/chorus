import { isOpencodeProviderAuthPromptVisible } from "@chorus/contracts";
import { useEffect, useId, useRef, useState } from "react";
import {
  fetchProviderOauthMethods,
  providerOauthErrorMessage,
  startProviderOauth,
} from "./provider-oauth-client";
import {
  oauthActionClass,
  oauthFieldClass,
  ProviderOauthFinish,
} from "./provider-oauth-finish";

type OauthMethod = Awaited<
  ReturnType<typeof fetchProviderOauthMethods>
>[number];
type OauthAttempt = Awaited<ReturnType<typeof startProviderOauth>>;
type OauthState =
  | { kind: "loading" }
  | { kind: "methods_failed" }
  | {
      kind: "ready";
      methods: OauthMethod[];
    };

export function ProviderOauthSettings({
  onConfigured,
  providerID,
}: {
  onConfigured: (providerIDs: string[]) => void;
  providerID: string;
}) {
  const [refresh, setRefresh] = useState(0);
  return (
    <ProviderOauthMethods
      key={refresh}
      onConfigured={onConfigured}
      onRetry={() => setRefresh((version) => version + 1)}
      providerID={providerID}
    />
  );
}

function ProviderOauthMethods({
  onConfigured,
  onRetry,
  providerID,
}: {
  onConfigured: (providerIDs: string[]) => void;
  onRetry: () => void;
  providerID: string;
}) {
  const [state, setState] = useState<OauthState>({ kind: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    fetchProviderOauthMethods(providerID, controller.signal)
      .then((methods) => {
        if (!controller.signal.aborted) {
          setState({ kind: "ready", methods });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setState({ kind: "methods_failed" });
        }
      });
    return () => controller.abort();
  }, [providerID]);

  if (state.kind === "loading") {
    return <p role="status">Loading sign-in options…</p>;
  }
  if (state.kind === "methods_failed") {
    return (
      <div className="space-y-1.5">
        <p className="text-rose-200" role="alert">
          Could not load sign-in options.
        </p>
        <button className={oauthActionClass} onClick={onRetry} type="button">
          Retry
        </button>
      </div>
    );
  }
  const [firstMethod] = state.methods;
  if (!firstMethod) {
    return <p>No account sign-in methods are available.</p>;
  }

  return (
    <ProviderOauthForm
      firstMethod={firstMethod}
      methods={state.methods}
      onConfigured={onConfigured}
      providerID={providerID}
    />
  );
}

type StartState =
  | { kind: "form"; error?: string }
  | { kind: "starting" }
  | { kind: "authorized"; attempt: OauthAttempt };

function ProviderOauthForm({
  firstMethod,
  methods,
  onConfigured,
  providerID,
}: {
  firstMethod: OauthMethod;
  methods: OauthMethod[];
  onConfigured: (providerIDs: string[]) => void;
  providerID: string;
}) {
  const [method, setMethod] = useState(firstMethod);
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [state, setState] = useState<StartState>({ kind: "form" });
  const pending = useRef<AbortController | null>(null);
  const promptIdPrefix = useId();

  useEffect(() => () => pending.current?.abort(), []);

  const prompts = method.prompts ?? [];
  const visiblePrompts = prompts.filter((prompt) =>
    isOpencodeProviderAuthPromptVisible(prompt, inputs)
  );

  async function start(form: FormData) {
    if (pending.current) {
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setState({ kind: "starting" });
    try {
      const attempt = await startProviderOauth(
        {
          inputs: Object.fromEntries(
            visiblePrompts.map(({ key }) => [key, String(form.get(key) ?? "")])
          ),
          method: method.method,
          providerID,
        },
        controller.signal
      );
      if (!controller.signal.aborted) {
        setState({ kind: "authorized", attempt });
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setState({ kind: "form", error: providerOauthErrorMessage(error) });
      }
    } finally {
      pending.current = null;
    }
  }

  if (state.kind === "authorized") {
    return (
      <ProviderOauthFinish
        attempt={state.attempt}
        onConfigured={onConfigured}
        onRestart={() => setState({ kind: "form" })}
      />
    );
  }

  const starting = state.kind === "starting";
  return (
    <form
      className="ph-no-capture space-y-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (!starting) {
          start(new FormData(event.currentTarget));
        }
      }}
    >
      {methods.length > 1 ? (
        <label className="block space-y-1">
          <span>Sign-in method</span>
          <select
            className={oauthFieldClass}
            disabled={starting}
            onChange={(event) => {
              const selected = methods.find(
                (option) => String(option.method) === event.target.value
              );
              if (selected) {
                setMethod(selected);
                setInputs({});
              }
            }}
            value={method.method}
          >
            {methods.map((option) => (
              <option key={option.method} value={option.method}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {visiblePrompts.map((prompt) => {
        const promptId = `${promptIdPrefix}-${prompt.key}`;
        const onChange = (value: string) =>
          setInputs((current) => ({ ...current, [prompt.key]: value }));
        return (
          <label
            className="block space-y-1"
            htmlFor={promptId}
            key={prompt.key}
          >
            <span>{prompt.message}</span>
            {prompt.type === "select" ? (
              <select
                className={oauthFieldClass}
                disabled={starting}
                id={promptId}
                name={prompt.key}
                onChange={(event) => onChange(event.target.value)}
                required
                value={inputs[prompt.key] ?? ""}
              >
                <option disabled value="">
                  Select an option
                </option>
                {prompt.options.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            ) : (
              <input
                className={oauthFieldClass}
                disabled={starting}
                id={promptId}
                name={prompt.key}
                onChange={(event) => onChange(event.target.value)}
                placeholder={prompt.placeholder}
                value={inputs[prompt.key] ?? ""}
              />
            )}
          </label>
        );
      })}
      <button className={oauthActionClass} disabled={starting} type="submit">
        {starting ? "Starting sign-in…" : "Sign in"}
      </button>
      {state.kind === "form" && state.error ? (
        <p className="text-rose-200" role="alert">
          {state.error}
        </p>
      ) : null}
    </form>
  );
}
