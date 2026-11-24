import {
  relayPairingClaimResponseSchema,
  relayPairingContinuationInputSchema,
  relayPairingContinuationSchema,
} from "@chorus/contracts";
import type { z } from "zod";
import { button, element, json, message, PortalRequestError } from "./request";

const STORAGE_KEY = "chorus:pair:continuation";
const QR_FINGERPRINT_KEY = "chorus:pair:qr-fingerprint";
const OPTIONS = { method: "POST" };
type PairingInput = z.infer<typeof relayPairingContinuationInputSchema>;
type Continuation = z.infer<typeof relayPairingContinuationSchema>;

function restoreContinuation(): Continuation | null {
  try {
    const parsed = relayPairingContinuationSchema.safeParse(
      JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null")
    );
    return parsed.success && parsed.data.expiresAt > Date.now()
      ? parsed.data
      : null;
  } catch {
    return null;
  }
}

function clearContinuation(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
    sessionStorage.removeItem(QR_FINGERPRINT_KEY);
  } catch {
    // An in-memory continuation can still be used in an authenticated tab.
  }
}

async function fingerprintQr(secret: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(secret)
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

function matchesStoredQr(fingerprint: string): boolean {
  try {
    return sessionStorage.getItem(QR_FINGERPRINT_KEY) === fingerprint;
  } catch {
    return false;
  }
}

function openSignIn(continuation: Continuation): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(continuation));
  } catch {
    throw new Error(
      "This browser cannot keep pairing through sign-in. Open Chorus in your usual browser and try again."
    );
  }
  location.assign("/pair/sign-in");
}

export function setupPairing(signOut: () => Promise<void>) {
  const form = element("pair-form");
  const codeElement = element("pair-code");
  const openElement = element("pair-open");
  if (
    !(
      codeElement instanceof HTMLInputElement &&
      openElement instanceof HTMLAnchorElement
    )
  ) {
    throw new Error("Pairing controls are unavailable.");
  }
  const code = codeElement;
  const open = openElement;

  const fragment = location.hash.slice(1);
  if (fragment) {
    history.replaceState(null, "", "/pair");
  }
  const qr = relayPairingContinuationInputSchema.safeParse({
    method: "qr",
    secret: fragment,
  });
  let pending: PairingInput | null = qr.success ? qr.data : null;
  let continuation = restoreContinuation();
  let qrFingerprint: string | null = null;
  let account: string | null = null;
  let busy = false;
  const retry = button("pair-retry");
  const switchAccount = button("pair-switch");
  const reset = element("pair-reset");

  reset.onclick = clearContinuation;
  window.addEventListener("hashchange", () => {
    if (location.hash) {
      location.reload();
    }
  });
  window.addEventListener("pageshow", ({ persisted }) => {
    if (persisted) {
      location.reload();
    }
  });

  async function claim(current: Continuation) {
    if (!account) {
      openSignIn(current);
      return;
    }
    const result = await json(
      "/v1/pairing/claim",
      relayPairingClaimResponseSchema,
      {
        ...OPTIONS,
        body: JSON.stringify({ continuation: current.continuation }),
      }
    );
    const target = new URL(result.handoffUrl);
    if (
      target.username ||
      target.password ||
      target.port ||
      target.search ||
      target.pathname !== "/auth/pairing" ||
      target.hash !== `#${result.intentId}.${result.handoff}`
    ) {
      throw new Error("Chorus returned an invalid connection address.");
    }
    element("pair-host").textContent = result.label;
    element("status").textContent = `Signed in as ${account}.`;
    open.href = target.href;
    open.onclick = (event) => {
      if (!result.complete && result.expiresAt <= Date.now()) {
        event.preventDefault();
        element("pair-confirm").hidden = true;
        message(
          new Error("This connection expired. Create a new code in Chorus.")
        );
      }
    };
    element("pair-confirm").hidden = false;
    element("pair-heading").focus();
  }

  async function advance(): Promise<void> {
    if (busy) {
      return;
    }
    busy = true;
    retry.hidden = true;
    button("pair-submit").disabled = true;
    element("status").textContent = "Checking your connection…";
    try {
      if (pending) {
        continuation = await json(
          "/v1/pairing/continuations",
          relayPairingContinuationSchema,
          { ...OPTIONS, body: JSON.stringify(pending) }
        );
        pending = null;
        code.value = "";
        form.hidden = true;
        reset.hidden = false;
        try {
          sessionStorage.setItem(STORAGE_KEY, JSON.stringify(continuation));
          if (qrFingerprint) {
            sessionStorage.setItem(QR_FINGERPRINT_KEY, qrFingerprint);
          } else {
            sessionStorage.removeItem(QR_FINGERPRINT_KEY);
          }
        } catch {
          // Signed-in users can finish in the current page.
        }
      }
      if (continuation) {
        await claim(continuation);
      }
    } catch (error) {
      handleFailure(error);
    } finally {
      busy = false;
      button("pair-submit").disabled = false;
    }
  }

  function handleFailure(error: unknown): void {
    reset.hidden = false;
    if (error instanceof PortalRequestError && error.status === 404) {
      switchAccount.hidden = !account;
      message(
        new Error(
          "This code is unavailable. Check that the computer is online and that you signed in with the account that enabled internet access. You can also create a new code."
        )
      );
      return;
    }
    if (error instanceof PortalRequestError && error.status === 401) {
      account = null;
    }
    retry.hidden = false;
    message(error);
  }

  retry.onclick = advance;
  switchAccount.onclick = async () => {
    switchAccount.disabled = true;
    try {
      await signOut();
      if (continuation) {
        openSignIn(continuation);
      }
    } catch (error) {
      message(error);
    } finally {
      switchAccount.disabled = false;
    }
  };

  form.onsubmit = (event) => {
    event.preventDefault();
    if (busy) {
      return;
    }
    const input = relayPairingContinuationInputSchema.safeParse({
      method: "manual",
      code: code.value,
    });
    if (!input.success) {
      message(new Error("Enter the eight-character code shown in Chorus."));
      code.focus();
      return;
    }
    qrFingerprint = null;
    pending = input.data;
    advance();
  };

  return {
    async start(email: string | null) {
      account = email;
      if (pending?.method === "qr") {
        qrFingerprint = await fingerprintQr(pending.secret);
        if (continuation && matchesStoredQr(qrFingerprint)) {
          pending = null;
        } else {
          clearContinuation();
          continuation = null;
        }
      }
      if (pending || continuation) {
        reset.hidden = false;
        return advance();
      }
      form.hidden = false;
      element("status").textContent = fragment
        ? "This QR link is incomplete. Enter a code or scan a new QR."
        : "";
    },
  };
}
