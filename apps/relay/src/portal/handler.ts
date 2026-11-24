import type { RelayConfig } from "../config/relay-config";

const styles = Bun.file(new URL("./style.css", import.meta.url)).text();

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
<body><main><a href="/">CHORUS / CONNECTIONS</a>
<h1>${pairing || pairingSignIn ? "Connect this browser" : "Your work runs on your machines."}</h1>
<p>${pairing ? "Use the code shown in Internet access settings on your computer." : "This server connects your browser to Chorus on your laptop or VPS. Repositories, agents, and workspace state stay on your host."}</p>
<p id="status" role="status" aria-live="polite">Checking your account…</p>
<section id="sign-in" hidden><h2>${pairing ? "Sign in to continue pairing" : "Sign in to manage connections"}</h2>
<div class="cf-turnstile" data-sitekey="${html(config.turnstileSiteKey)}" data-action="relay-sign-in" data-callback="captchaReady"></div>
<button id="github" disabled>Continue with GitHub</button>
<button id="google" class="secondary" disabled>Continue with Google</button></section>
${
  pairing
    ? `<form id="pair-form" method="post" hidden>
<label for="pair-code">One-time code</label>
<input id="pair-code" name="code" type="text" spellcheck="false" autocapitalize="characters" autocomplete="off" maxlength="24" required>
<button id="pair-submit" type="submit">Continue</button>
</form>
<section id="pair-confirm" hidden aria-labelledby="pair-heading">
<h2 id="pair-heading" tabindex="-1">Confirm this computer</h2>
<p id="pair-host"></p>
<a id="pair-open" class="action">Connect and open Chorus</a>
</section>
<button id="pair-retry" class="secondary" hidden>Try again</button>
<a id="pair-reset" href="/pair" hidden>Use a different code</a>
<button id="pair-switch" class="secondary" hidden>Switch account</button>`
    : ""
}
<section id="enrollment" hidden><h2>Connect this host?</h2><p id="host-name"></p>
<p>Only approve a request you started in Chorus on your own machine.</p>
<p>Host identity: <code id="host-id"></code></p>
<p>Compare this key fingerprint with the one on that machine: <code id="host-key"></code></p>
<button id="approve">Approve connection</button></section>
<section id="hosts" hidden><h2>Your hosts</h2><p>Enable remote access in Chorus on a machine to add it here.</p>
<div id="host-list"></div><a class="action" href="/pair">Connect this browser</a><button id="refresh-hosts" class="secondary">Refresh hosts</button><button id="logout" class="secondary">Sign out</button></section>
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
