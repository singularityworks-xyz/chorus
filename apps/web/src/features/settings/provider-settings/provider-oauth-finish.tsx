import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
  providerOauthErrorMessage,
  type startProviderOauth,
  waitForProviderOauth,
} from "./provider-oauth-client";

export const oauthActionClass =
  "inline-flex min-h-8 items-center border border-cyan-400/20 bg-cyan-400/[0.07] px-2 text-[11px] text-cyan-100 hover:bg-cyan-400/[0.14] disabled:opacity-50";
export const oauthFieldClass =
  "h-8 min-w-0 w-full border border-white/12 bg-zinc-950 px-2 text-sm text-white/90 outline-none focus:border-cyan-300/60";

type FinishState =
  | { kind: "ready"; error?: string }
  | { kind: "waiting" }
  | { kind: "failed" };

export function ProviderOauthFinish({
  attempt,
  onConfigured,
  onRestart,
}: {
  attempt: Awaited<ReturnType<typeof startProviderOauth>>;
  onConfigured: (providerIDs: string[]) => void;
  onRestart: () => void;
}) {
  const { attemptID, authorization } = attempt;
  const [state, setState] = useState<FinishState>({ kind: "ready" });
  const pending = useRef<AbortController | null>(null);

  const resumeExchange = useEffectEvent(() => finish());
  const exchanging = attempt.exchanging;
  useEffect(() => {
    if (exchanging) {
      resumeExchange();
    }
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [exchanging]);

  async function finish(input?: { cancel?: true; code?: string }) {
    if (pending.current) {
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    const signal = controller.signal;
    setState({ kind: "waiting" });
    try {
      const result = await waitForProviderOauth(
        { attemptID, ...input },
        signal
      );
      signal.throwIfAborted();
      if (result.kind === "configured") {
        onConfigured(result.providerIDs);
      } else if (input?.cancel) {
        onRestart();
      } else {
        setState({ kind: "failed" });
      }
    } catch (error) {
      if (!signal.aborted) {
        setState({ kind: "ready", error: providerOauthErrorMessage(error) });
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
      }
    }
  }

  if (state.kind === "failed") {
    return (
      <div className="space-y-1.5">
        <p className="text-rose-200" role="alert">
          Sign-in failed or expired. Start again.
        </p>
        <button className={oauthActionClass} onClick={onRestart} type="button">
          Start again
        </button>
      </div>
    );
  }

  const waiting = state.kind === "waiting";
  return (
    <div className="ph-no-capture space-y-1.5">
      <p>{authorization.instructions}</p>
      <a
        className={oauthActionClass}
        href={authorization.url}
        onClick={() => {
          if (authorization.method === "auto") {
            finish();
          }
        }}
        rel="noopener noreferrer"
        target="_blank"
      >
        Open sign-in page
      </a>
      {authorization.method === "code" ? (
        <form
          className="flex gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            const code = String(
              new FormData(event.currentTarget).get("code") ?? ""
            ).trim();
            if (code) {
              finish({ code });
            }
          }}
        >
          <input
            aria-label="Authorization code"
            autoComplete="off"
            className={oauthFieldClass}
            disabled={waiting}
            maxLength={4096}
            name="code"
            placeholder="Authorization code"
            required
            type="password"
          />
          <button
            className={`${oauthActionClass} shrink-0`}
            disabled={waiting}
            type="submit"
          >
            Finish sign-in
          </button>
        </form>
      ) : null}
      {waiting || exchanging ? null : (
        <button
          className={oauthActionClass}
          onClick={() => finish({ cancel: true })}
          type="button"
        >
          Cancel sign-in
        </button>
      )}
      {waiting ? <p role="status">Waiting for provider sign-in…</p> : null}
      {state.kind === "ready" && state.error ? (
        <p className="text-rose-200" role="alert">
          {state.error}
        </p>
      ) : null}
    </div>
  );
}
