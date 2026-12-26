import { execFileSync } from "node:child_process";
import type { Page } from "@playwright/test";
import { z } from "zod";

export const account = "https://accounts.example.com";
export const pair = `${account}/pair`;
export const host = "https://h-chorus.hosts.example.net";
export const secret = "X".repeat(43);
export const qr = `${pair}#${secret}`;
export const continuation = "a".repeat(64);
const intentId = "a91c3e2e-5fcb-411b-a10c-8a13bd38f456";
const handoff = "b".repeat(64);
export const claim = {
  complete: false,
  hostId: "44d2c4ee-6eb8-4189-bee4-a778c70bb1cc",
  label: "Studio computer",
  handoff,
  intentId,
  handoffUrl: `${host}/auth/pairing#${intentId}.${handoff}`,
  expiresAt: Date.now() + 600_000,
};
const documentSchema = z.object({
  body: z.string(),
  headers: z.record(z.string(), z.string()),
});
const pagesSchema = z.object({
  account: documentSchema,
  pair: documentSchema,
  signIn: documentSchema,
  handoff: documentSchema,
  portal: z.string(),
});
let pages: z.infer<typeof pagesSchema> | undefined;
function renderPages() {
  pages ??= pagesSchema.parse(
    JSON.parse(
      execFileSync("bun", ["e2e/remote-pairing-pages.ts"], { encoding: "utf8" })
    )
  );
  return pages;
}

export async function setupPortal(page: Page) {
  const html = renderPages();
  const signIns: unknown[] = [];
  const entries: unknown[] = [];
  const claims: unknown[] = [];
  const redeems: unknown[] = [];
  const revocations: string[] = [];
  const urls: string[] = [];
  const state = {
    signedIn: true,
    claimStatus: 200,
    redeemStatus: 200,
    result: claim,
    signIns,
    entries,
    claims,
    redeems,
    revocations,
    urls,
    hostReferrer: null as string | null,
  };
  const directoryHost = {
    hostId: claim.hostId,
    hostname: new URL(host).hostname,
    label: claim.label,
    online: true,
    state: "connected",
    lastSeenAt: null,
  };
  // Intercept every origin, including the sign-in widget. No live login,
  // tunnel, external scripts or DNS access are needed.
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    urls.push(request.url());
    switch (`${request.method()} ${url.origin}${url.pathname}`) {
      case `GET ${account}/`:
        return route.fulfill(html.account);
      case `GET ${pair}`:
        return route.fulfill(html.pair);
      case `GET ${pair}/sign-in`:
        return route.fulfill(html.signIn);
      case `GET ${account}/assets/portal.js`:
        return route.fulfill({
          contentType: "text/javascript",
          body: html.portal,
        });
      case "GET https://challenges.cloudflare.com/turnstile/v0/api.js":
        return route.fulfill({
          contentType: "text/javascript",
          body: 'window.captchaReady("test-token")',
        });
      case `GET ${account}/api/auth/get-session`:
        return route.fulfill({
          contentType: "application/json",
          body: JSON.stringify(
            state.signedIn
              ? { user: { emailVerified: true, email: "test@example.com" } }
              : null
          ),
        });
      case `POST ${account}/api/auth/sign-in/social`:
        signIns.push(request.postDataJSON());
        state.signedIn = true;
        return route.fulfill({ json: { url: pair } });
      case `POST ${account}/v1/pairing/continuations`:
        entries.push(request.postDataJSON());
        return route.fulfill({
          json: { continuation, expiresAt: Date.now() + 120_000 },
        });
      case `POST ${account}/v1/pairing/claim`:
        claims.push(request.postDataJSON());
        return route.fulfill({
          status: state.claimStatus,
          headers: { "retry-after": "17" },
          json: state.claimStatus === 200 ? state.result : {},
        });
      case `GET ${host}/auth/pairing`:
        state.hostReferrer = await request.headerValue("referer");
        return route.fulfill(html.handoff);
      case `POST ${host}/auth/pairing/redeem`:
        redeems.push(request.postDataJSON());
        return route.fulfill({
          status: state.redeemStatus,
          json: { connected: state.redeemStatus === 200 },
        });
      case `GET ${host}/`:
        return route.fulfill({
          contentType: "text/html",
          body: "<title>Host workspace</title>",
        });
      case `GET ${account}/v1/hosts`:
        return route.fulfill({
          json: { hosts: revocations.length ? [] : [directoryHost] },
        });
      case `DELETE ${account}/v1/hosts/${claim.hostId}`:
        revocations.push(claim.hostId);
        return route.fulfill({ json: { revoked: true } });
      default:
        return route.abort();
    }
  });
  return state;
}
