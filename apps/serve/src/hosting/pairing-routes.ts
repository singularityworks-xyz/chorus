import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import {
  hostPairingRedeemRequestSchema,
  PAIRING_RETURN_TARGET_KEY,
  REMOTE_INGRESS_HEADER,
  relayHttpsOriginSchema,
} from "@chorus/contracts";
import { Elysia } from "elysia";
import { LoginRateLimiter } from "../auth/brute-force";
import { clientIp } from "../auth/routes";
import { SESSION_TTL_SECONDS } from "../auth/session";
import { sessionHeaders } from "../auth/session-headers";
import {
  DeviceLimitError,
  PairingSessionConflictError,
  type SessionRegistry,
} from "../auth/session-registry";
import { RemoteConnectionError } from "./enrollment-client";

const ATTEMPT_COOKIE = "__Host-chorus_pair_attempt";
const ATTEMPT_SHAPE = /^[a-f0-9]{64}$/;
const ATTEMPT_TTL_SECONDS = 600;
const RATE_WINDOW_MS = 60_000;

interface HostPairingGateway {
  acceptsPairingRequest(
    request: Request,
    allowMissingOrigin?: boolean
  ): boolean;
  readonly accountOrigin: string | null;
  completePairingHandoff(
    input: unknown,
    retryCompleted: boolean
  ): Promise<void>;
  verifyPairingHandoff(input: unknown): Promise<{ complete: boolean }>;
}

function readAttemptCookie(header: string | null): string | null {
  if (!header) {
    return null;
  }
  const values = header
    .split(";")
    .filter((part) => part.trim().split("=")[0] === ATTEMPT_COOKIE);
  if (values.length !== 1) {
    return null;
  }
  const value = values[0]?.slice(values[0].indexOf("=") + 1).trim();
  return value && ATTEMPT_SHAPE.test(value) ? value : null;
}

function attemptCookie(value: string): string {
  return `${ATTEMPT_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${ATTEMPT_TTL_SECONDS}`;
}

function pairingPage(nonce: string, accountOrigin: string | null): Response {
  const parsed = relayHttpsOriginSchema.safeParse(accountOrigin);
  const back = parsed.success
    ? `<p><a href="${new URL("/pair", parsed.data).href}">Return to account pairing</a></p>`
    : "";
  return new Response(
    `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Connect to Chorus</title><style nonce="${nonce}">
:root{color-scheme:dark;font:14px/1.5 Geist,system-ui,sans-serif;background:#0a0a0a;color:#fafafa}
body{min-height:100dvh;margin:0;display:grid;grid-template-rows:48px 1fr}
header{display:flex;align-items:center;gap:12px;padding:0 20px;border-bottom:1px solid #303030;font-size:12px;color:#a3a3a3}
header strong{color:#fafafa;font-size:14px}
main{align-self:start;width:min(calc(100% - 32px),400px);margin:clamp(32px,8vh,72px) auto;padding:20px;box-sizing:border-box;border:1px solid #303030;border-radius:8px;background:#141414;overflow-wrap:anywhere}
h1{margin:0;font-size:24px;line-height:1.2;letter-spacing:-.035em}
p{color:#a3a3a3}
button{min-height:44px;padding:8px 12px;border:0;border-radius:6px;background:#fafafa;color:#171717;font:inherit;font-weight:600;cursor:pointer}
button:disabled{opacity:.55;cursor:wait}
a{display:inline-flex;align-items:center;min-height:44px;color:#fafafa;text-underline-offset:3px}
:focus-visible{outline:2px solid #d4d4d4;outline-offset:3px}
</style></head><body><header><strong>Chorus</strong><span>Internet access</span></header><main><h1>Connect this browser</h1><p id="status" role="status" aria-live="polite">Checking the connection…</p><button id="retry" type="button" hidden>Try again</button>${back}</main>
<script nonce="${nonce}">
const statusNode=document.getElementById("status");
const retryButton=document.getElementById("retry");
const fragment=location.hash.slice(1);
history.replaceState(null,"",location.pathname);
const match=/^([0-9a-f-]{36})\\.([0-9a-f]{64})$/.exec(fragment);
let handoff=match?{intentId:match[1],handoff:match[2]}:null;
function returnTarget(){
  try {
    const key=${JSON.stringify(PAIRING_RETURN_TARGET_KEY)};
    const saved=sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    const target=new URL(saved||"/",location.origin);
    const board=target.searchParams.get("board");
    const card=target.searchParams.get("card");
    if(target.origin===location.origin && target.pathname==="/" && board && card){
      return "/?"+new URLSearchParams({board,card});
    }
  }catch{}
  return "/";
}
function showRetry(message){statusNode.textContent=message;retryButton.hidden=false;}
async function redeem(){
  if(!handoff)return;
  retryButton.disabled=true;
  retryButton.textContent="Connecting…";
  try{
    const response=await fetch("/auth/pairing/redeem",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(handoff),cache:"no-store",credentials:"same-origin",mode:"same-origin",redirect:"error"});
    if(response.ok){statusNode.textContent="Connected. Opening Chorus…";handoff=null;location.replace(returnTarget());return;}
    if(response.status===409){showRetry("This computer has reached its 10-device limit. Remove a device in Chorus settings, then try again.");}
    else if(response.status===429){showRetry("Too many connection attempts. Wait a minute, then try again.");}
    else if(response.status===404){handoff=null;statusNode.textContent="This connection link is no longer available. Return to your account and start again.";}
    else{showRetry("Chorus could not reach this computer. Check that it is online, then try again.");}
  }catch{
    showRetry("Chorus could not reach this computer. Check that it is online, then try again.");
  }finally{
    retryButton.disabled=false;
    retryButton.textContent="Try again";
  }
}
retryButton.addEventListener("click",()=>{void redeem();});
if(handoff){void redeem();}else{statusNode.textContent="This link is incomplete. Return to your account and start again.";}
</script></body></html>`,
    {
      headers: {
        "cache-control": "no-store, no-cache, private",
        "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
        "content-type": "text/html; charset=utf-8",
        "permissions-policy": "camera=(), microphone=(), geolocation=()",
        "referrer-policy": "no-referrer",
        "x-content-type-options": "nosniff",
      },
    }
  );
}

export function createHostPairingRoutes(options: {
  remote: HostPairingGateway;
  registry: SessionRegistry;
  token: string;
}) {
  const limiter = new LoginRateLimiter({
    maxAttempts: 20,
    windowMs: RATE_WINDOW_MS,
  });
  const attempts = new LoginRateLimiter({
    maxAttempts: 10,
    windowMs: RATE_WINDOW_MS,
  });
  let nextPruneAt = 0;
  return new Elysia({ serve: { maxRequestBodySize: 2048 } })
    .onRequest(({ request, set }) => {
      if (new URL(request.url).pathname.startsWith("/auth/pairing")) {
        set.headers["cache-control"] = "no-store";
      }
    })
    .onError(({ error, set }) => {
      set.headers["cache-control"] = "no-store";
      if (error instanceof DeviceLimitError) {
        set.status = 409;
        return { code: "device_limit_reached" };
      }
      if (error instanceof PairingSessionConflictError) {
        set.status = 404;
        return { code: "pairing_unavailable" };
      }
      if (error instanceof RemoteConnectionError) {
        set.status = error.code === "relay_unreachable" ? 503 : 404;
        return {
          code:
            error.code === "relay_unreachable"
              ? "pairing_temporarily_unavailable"
              : "pairing_unavailable",
        };
      }
      set.status = 503;
      return { code: "pairing_temporarily_unavailable" };
    })
    .get("/auth/pairing", ({ request, set }) => {
      if (!options.remote.acceptsPairingRequest(request)) {
        set.status = 404;
        return { code: "not_found" };
      }
      let attempt = readAttemptCookie(request.headers.get("cookie"));
      if (!attempt) {
        attempt = randomBytes(32).toString("hex");
        set.headers["set-cookie"] = attemptCookie(attempt);
      }
      return pairingPage(crypto.randomUUID(), options.remote.accountOrigin);
    })
    .post("/auth/pairing/redeem", async ({ request, server, set }) => {
      set.headers["cache-control"] = "no-store";
      if (!options.remote.acceptsPairingRequest(request, false)) {
        set.status = 404;
        return { code: "pairing_unavailable" };
      }
      const cloudflareIp = request.headers.get("cf-connecting-ip");
      const source =
        request.headers.get(REMOTE_INGRESS_HEADER) === "cloudflare" &&
        cloudflareIp &&
        isIP(cloudflareIp)
          ? cloudflareIp
          : clientIp(server ?? null, request);
      const now = Date.now();
      if (now >= nextPruneAt) {
        nextPruneAt = now + RATE_WINDOW_MS;
        limiter.prune();
        attempts.prune();
      }
      if (limiter.isBlocked(source) === "rate-limited") {
        set.status = 429;
        set.headers["retry-after"] = "60";
        return { code: "rate_limited" };
      }
      limiter.recordFailure(source);
      const browserAttempt = readAttemptCookie(request.headers.get("cookie"));
      const body = hostPairingRedeemRequestSchema.safeParse(
        await request.json().catch(() => null)
      );
      if (!(browserAttempt && body.success)) {
        set.status = 404;
        return { code: "pairing_unavailable" };
      }
      if (attempts.isBlocked(browserAttempt) === "rate-limited") {
        set.status = 429;
        set.headers["retry-after"] = "60";
        return { code: "rate_limited" };
      }
      attempts.recordFailure(browserAttempt);
      const handoff = { ...body.data, browserAttempt };
      const verified = await options.remote.verifyPairingHandoff(handoff);
      const deviceId = options.registry.pairingDeviceId({
        browserAttempt,
        intentId: handoff.intentId,
      });
      await options.remote.completePairingHandoff(
        { ...handoff, deviceId },
        verified.complete
      );
      const expiresAt = Date.now() + SESSION_TTL_SECONDS * 1000;
      const issued = options.registry.issuePairingSession({
        browserAttempt,
        expiresAt,
        intentId: handoff.intentId,
        label: "Remote browser",
      });
      limiter.reset(source);
      set.headers["set-cookie"] = await sessionHeaders(
        {
          cookie: `v2.${issued.credential}`,
          deviceId: issued.deviceId,
          expiresAt: issued.expiresAt,
        },
        options.token,
        true
      );
      return { connected: true };
    });
}
