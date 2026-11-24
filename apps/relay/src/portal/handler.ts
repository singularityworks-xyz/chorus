import type { RelayConfig } from "../config/relay-config";

const styles = Bun.file(new URL("./style.css", import.meta.url)).text();
const INTRO = {
  account: "Open Chorus on your laptop or VPS from this browser.",
  pair: "Enter the one-time code from Settings → Devices → Internet access on your computer.",
  "pair-sign-in":
    "Use the account that enabled internet access on your computer.",
};

function html(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export async function renderPortal(
  config: RelayConfig,
  page: "account" | "pair" | "pair-sign-in" = "account"
): Promise<Response> {
  const nonce = crypto.randomUUID();
  const pairing = page === "pair";
  const pairingSignIn = page === "pair-sign-in";
  const turnstile = pairing ? "" : " https://challenges.cloudflare.com";
  return new Response(
    `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Chorus connections</title><style nonce="${nonce}">${await styles}</style></head>
<body class="${pairing || pairingSignIn ? "pairing" : "directory"}">
<header class="portal-header"><a href="/" class="wordmark">Chorus</a><span>Internet access</span></header>
<main><div class="intro">
<h1>${pairing || pairingSignIn ? "Connect this browser" : "Your work runs on your machines"}</h1>
<p>${INTRO[page]}</p></div>
<p id="status" role="status" aria-live="polite">Checking your account…</p>
<section id="sign-in" class="surface" hidden><h2>${pairingSignIn ? "Sign in to continue pairing" : "Sign in to manage connections"}</h2>
<div class="cf-turnstile" data-sitekey="${html(config.turnstileSiteKey)}" data-theme="dark" data-size="compact" data-action="relay-sign-in" data-callback="captchaReady"></div>
<div class="actions"><button id="github" disabled>Continue with GitHub</button>
<button id="google" class="secondary" disabled>Continue with Google</button></div></section>
${
  pairing
    ? `<form id="pair-form" class="surface" method="post" hidden>
<label for="pair-code">One-time code</label>
<input id="pair-code" name="code" type="text" spellcheck="false" autocapitalize="characters" autocomplete="one-time-code" maxlength="24" required>
<button id="pair-submit" type="submit">Continue</button>
</form>
<section id="pair-confirm" class="surface" hidden aria-labelledby="pair-heading">
<h2 id="pair-heading" tabindex="-1">Confirm this computer</h2>
<p id="pair-host"></p>
<a id="pair-open" class="action">Connect and open Chorus</a>
</section>
<div class="actions"><button id="pair-retry" class="secondary" hidden>Try again</button>
<a id="pair-reset" href="/pair" hidden>Use a different code</a>
<button id="pair-switch" class="secondary" hidden>Switch account</button></div>`
    : ""
}
<section id="enrollment" class="surface" hidden><h2>Connect this computer?</h2><p id="host-name"></p>
<p>Only approve a request you started in Chorus on your own machine.</p>
<p>Host identity: <code id="host-id"></code></p>
<p>Compare this key fingerprint with the one on that machine: <code id="host-key"></code></p>
<button id="approve">Approve connection</button></section>
<section id="hosts" class="surface" hidden><h2>Your computers</h2>
<div id="host-list"></div><div class="actions"><a class="action" href="/pair">Connect this browser</a><button id="refresh-hosts" class="secondary">Refresh</button><button id="logout" class="secondary">Sign out</button></div></section>
<noscript>JavaScript is needed to sign in and approve a host connection.</noscript>
<dialog id="disconnect-dialog" aria-labelledby="disconnect-title"><h2 id="disconnect-title">Disconnect host?</h2>
<p>Its local workspace stays on the machine. Remote access will stop.</p>
<button id="disconnect-cancel" class="secondary">Cancel</button><button id="disconnect-confirm">Disconnect</button></dialog></main>
<script nonce="${nonce}" type="module" src="/assets/portal.js"></script>
</body></html>`,
    {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'${turnstile}; style-src 'nonce-${nonce}'; connect-src 'self'${turnstile}; frame-src ${pairing ? "'none'" : turnstile.trim()}; img-src 'self' data:; base-uri 'none'; object-src 'none'; form-action 'self'; frame-ancestors 'none'`,
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
      },
    }
  );
}
