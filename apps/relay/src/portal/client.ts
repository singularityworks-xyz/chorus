import {
  relayEnrollmentApprovalSchema,
  relayEnrollmentDescriptionSchema,
  relayHostListSchema,
  serializeHostPublicKey,
} from "@chorus/contracts";
import { z } from "zod";
import { setupPairing } from "./pairing";
import { button, element, json, message, PortalRequestError } from "./request";

declare global {
  interface Window {
    captchaReady: (token: string) => void;
  }
}

let captchaToken = "";
let captchaLoaded = false;
function showSignIn() {
  element("sign-in").hidden = false;
  if (!captchaLoaded) {
    captchaLoaded = true;
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js";
    script.onerror = () =>
      message(
        new Error("Could not load the sign-in check. Refresh to try again.")
      );
    document.head.append(script);
  }
}

async function signOut() {
  await json("/api/auth/sign-out", z.object({ success: z.literal(true) }), {
    method: "POST",
    body: "{}",
  });
}

const pairingSignIn = location.pathname === "/pair/sign-in";
const pairing = document.getElementById("pair-form")
  ? setupPairing(signOut)
  : null;

window.captchaReady = (token) => {
  captchaToken = token;
  button("github").disabled = false;
  button("google").disabled = false;
};

for (const provider of ["github", "google"]) {
  button(provider).onclick = async () => {
    button(provider).disabled = true;
    try {
      element("status").textContent = "Opening sign-in…";
      const result = await json(
        "/api/auth/sign-in/social",
        z.object({ url: z.url() }),
        {
          method: "POST",
          headers: { "x-captcha-response": captchaToken },
          body: JSON.stringify({
            provider,
            callbackURL:
              location.origin + (pairingSignIn ? "/pair" : location.pathname),
            ...(pairingSignIn && {
              errorCallbackURL: `${location.origin}/pair/sign-in`,
            }),
          }),
        }
      );
      const target = new URL(result.url);
      if (target.protocol !== "https:") {
        throw new Error("Invalid sign-in destination.");
      }
      location.assign(target.href);
    } catch (error) {
      message(error);
      button(provider).disabled = false;
    }
  };
}

button("logout").onclick = async () => {
  try {
    await signOut();
    location.assign("/");
  } catch (error) {
    message(error);
  }
};

const ENROLLMENT_MESSAGES = {
  provisioning:
    "Approved. Chorus is setting up the tunnel. Keep the computer running.",
  approved: "Approved. Return to Chorus on the computer to finish setup.",
  complete: "Setup finished. Open Chorus when the computer shows Connected.",
  cancelled:
    "Setup cancelled. Start a new connection from Chorus on the computer.",
  failed:
    "Tunnel setup failed. Ask the relay operator to check Cloudflare before reconnecting.",
};

function showApproval(
  endpoint: string,
  status: keyof typeof ENROLLMENT_MESSAGES
) {
  element("enrollment").hidden = true;
  const label = document.createElement("span");
  label.textContent = ENROLLMENT_MESSAGES[status];
  element("status").replaceChildren(label);
  if (status !== "provisioning") {
    return;
  }

  async function refresh() {
    if (!label.isConnected) {
      return;
    }
    if (document.hidden) {
      window.setTimeout(refresh, 5000);
      return;
    }
    try {
      const info = await json(endpoint, relayEnrollmentDescriptionSchema);
      if (label.isConnected && info.status !== "pending") {
        showApproval(endpoint, info.status);
      }
    } catch (error) {
      if (!label.isConnected) {
        return;
      }
      if (error instanceof PortalRequestError && error.status === 409) {
        label.textContent =
          "Setup expired or the computer was removed. Start again from Chorus.";
      } else {
        message(error);
      }
    }
  }
  window.setTimeout(refresh, 5000);
}

async function showEnrollment(): Promise<void> {
  const id = z.uuid().parse(location.pathname.split("/")[2]);
  const endpoint = `/v1/enrollments/${encodeURIComponent(id)}`;
  const info = await json(endpoint, relayEnrollmentDescriptionSchema);
  if (info.status !== "pending") {
    showApproval(endpoint, info.status);
    return;
  }
  element("host-name").textContent = info.label;
  element("host-id").textContent = info.hostId;
  const keyBytes = new TextEncoder().encode(
    serializeHostPublicKey(info.publicKey)
  );
  const fingerprint = new Uint8Array(
    await crypto.subtle.digest("SHA-256", keyBytes)
  );
  element("host-key").textContent = [...fingerprint]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  element("enrollment").hidden = false;
  button("approve").disabled = info.expiresAt <= Date.now();
  button("approve").onclick = async () => {
    button("approve").disabled = true;
    try {
      const result = await json(
        `${endpoint}/approve`,
        relayEnrollmentApprovalSchema,
        { method: "POST", body: "{}" }
      );
      showApproval(endpoint, result.status);
    } catch (error) {
      message(error);
      button("approve").disabled = false;
    }
  };
}

let directorySignature = "";
let disconnecting = false;

const DIRECTORY_LABELS = {
  connected: "Connected",
  offline: "Offline",
  setting_up: "Setting up",
  paused: "Internet access paused",
  removing: "Removing access",
};
const LAST_SEEN = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

function renderHosts(
  hosts: z.infer<typeof relayHostListSchema>["hosts"]
): void {
  const signature = JSON.stringify(hosts);
  if (signature === directorySignature || disconnecting) {
    return;
  }
  directorySignature = signature;
  const list = element("host-list");
  list.replaceChildren();
  if (hosts.length === 0) {
    const empty = document.createElement("p");
    empty.textContent =
      "Enable internet access in Chorus on a computer to add it here.";
    list.append(empty);
  }
  for (const host of hosts) {
    const row = document.createElement("div");
    row.className = "host";
    const title = document.createElement("strong");
    title.textContent = host.label;
    row.append(title);
    const detail = document.createElement("p");
    detail.className = host.online ? "host-online" : "";
    detail.textContent = DIRECTORY_LABELS[host.state];
    if (host.state === "offline" && host.lastSeenAt) {
      detail.textContent += ` · Last seen ${LAST_SEEN.format(host.lastSeenAt)}`;
    }
    row.append(detail);
    if (host.online) {
      const link = document.createElement("a");
      link.href = `https://${host.hostname}/`;
      link.className = "action";
      link.textContent = "Open Chorus";
      row.append(link);
    }
    const revoke = document.createElement("button");
    revoke.className = "secondary";
    revoke.textContent = "Disconnect host";
    revoke.onclick = async () => {
      disconnecting = true;
      try {
        if (!(await confirmDisconnect())) {
          return;
        }
        revoke.disabled = true;
        await json(
          `/v1/hosts/${encodeURIComponent(host.hostId)}`,
          z.object({ revoked: z.literal(true) }),
          { method: "DELETE" }
        );
        row.remove();
        directorySignature = "";
        element("status").textContent = "Host disconnected.";
      } catch (error) {
        message(error);
        revoke.disabled = false;
      } finally {
        disconnecting = false;
      }
    };
    if (host.state !== "removing") {
      row.append(revoke);
    }
    list.append(row);
  }
}

function startDirectory(): void {
  const refreshButton = button("refresh-hosts");
  const list = element("host-list");
  let refreshedAt = 0;
  element("hosts").hidden = false;

  async function refresh(manual: boolean): Promise<void> {
    if (
      refreshButton.disabled ||
      disconnecting ||
      (!manual &&
        (document.hidden ||
          list.contains(document.activeElement) ||
          Date.now() - refreshedAt < 20_000))
    ) {
      return;
    }
    refreshButton.disabled = true;
    refreshedAt = Date.now();
    try {
      const result = await json("/v1/hosts", relayHostListSchema);
      renderHosts(result.hosts);
    } catch (error) {
      if (manual || !directorySignature) {
        message(error);
      }
    } finally {
      refreshButton.disabled = false;
    }
  }

  refreshButton.onclick = () => refresh(true);
  document.addEventListener("visibilitychange", () => refresh(false));
  window.setInterval(() => refresh(false), 20_000);
  refresh(true).catch(message);
}

function confirmDisconnect(): Promise<boolean> {
  const dialog = element("disconnect-dialog");
  if (!(dialog instanceof HTMLDialogElement) || dialog.open) {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    dialog.returnValue = "";
    dialog.onclose = () => resolve(dialog.returnValue === "disconnect");
    button("disconnect-cancel").onclick = () => dialog.close("cancel");
    button("disconnect-confirm").onclick = () => dialog.close("disconnect");
    dialog.showModal();
  });
}

async function load(): Promise<void> {
  try {
    const session = await json(
      "/api/auth/get-session",
      z
        .object({
          user: z.object({ emailVerified: z.boolean(), email: z.string() }),
        })
        .nullable()
    );
    if (pairing) {
      await pairing.start(
        session?.user.emailVerified ? session.user.email : null
      );
      return;
    }
    if (pairingSignIn && session?.user.emailVerified) {
      location.replace("/pair");
      return;
    }
    if (!session?.user.emailVerified) {
      showSignIn();
      element("status").textContent =
        pairingSignIn && new URLSearchParams(location.search).has("error")
          ? "Sign-in did not finish. Choose a provider to continue pairing."
          : "Sign in to continue.";
      return;
    }
    element("status").textContent =
      "Signed in. Workspace access still requires approval from its host.";
    if (location.pathname.startsWith("/enroll/")) {
      await showEnrollment();
    }
    startDirectory();
  } catch (error) {
    message(error);
  }
}

load().catch(message);
