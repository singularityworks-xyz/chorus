import { relayEnrollmentRequestSchema } from "@chorus/contracts";
import { Elysia } from "elysia";
import { z } from "zod";
import { INTERNAL_AUTH_HEADER, type RelayAuth } from "./auth/service";
import type { RelayConfig } from "./config/relay-config";
import type { RelayEnrollment } from "./enrollment/service";
import {
  RelayPairing,
  RelayPairingError,
  RelayPairingRateLimitError,
} from "./pairing/service";
import { renderPortal } from "./portal/handler";
import { RelayRateLimiter } from "./rate-limit/limiter";
import { RELAY_RATE_POLICIES } from "./rate-limit/policies";
import { PostgresRelayRateBucketStore } from "./rate-limit/postgres-store";
import { SharedRelayRateLimiter } from "./rate-limit/shared";
import { type RelayRegistry, RelayRegistryError } from "./registry/service";

export function createRelayApp(options: {
  auth: RelayAuth;
  registry: RelayRegistry;
  enrollment: RelayEnrollment;
  config: RelayConfig;
  sharedRateLimiter?: SharedRelayRateLimiter;
}) {
  const { auth, registry, enrollment, config } = options;
  const limiter = new RelayRateLimiter();
  const sharedRateLimiter =
    options.sharedRateLimiter ??
    new SharedRelayRateLimiter(
      new PostgresRelayRateBucketStore(registry.pool),
      config.authSecret
    );
  const pairing = new RelayPairing({ config, registry, sharedRateLimiter });
  function rateLimitedResponse(retryAfterSeconds: number): Response {
    return Response.json(
      { code: "rate_limited" },
      {
        headers: { "retry-after": String(retryAfterSeconds) },
        status: 429,
      }
    );
  }
  async function account(request: Request) {
    const session = await auth.auth.api.getSession({
      headers: request.headers,
    });
    return session?.user.emailVerified ? session : null;
  }

  return new Elysia({ serve: { maxRequestBodySize: 65_536 } })
    .onRequest(({ request, set }) => {
      set.headers["cache-control"] = "no-store";
      set.headers["x-content-type-options"] = "nosniff";
      set.headers["referrer-policy"] = "no-referrer";
      if (request.headers.has(INTERNAL_AUTH_HEADER)) {
        return new Response(null, { status: 400 });
      }
      const path = new URL(request.url).pathname;
      const key = request.headers.get("x-real-ip") ?? "unknown";
      if (!limiter.allow(key, 600)) {
        return Response.json(
          { code: "rate_limited" },
          { status: 429, headers: { "retry-after": "60" } }
        );
      }
      if (
        path.startsWith("/v1/") &&
        request.method !== "GET" &&
        path !== "/v1/enrollments" &&
        path !== "/v1/enrollments/poll" &&
        path !== "/v1/enrollments/ack" &&
        ![
          "/v1/hosts/pairing",
          "/v1/hosts/pairing/verify",
          "/v1/hosts/pairing/complete",
          "/v1/hosts/presence",
        ].includes(path) &&
        request.headers.get("origin") !== config.accountOrigin
      ) {
        return Response.json({ code: "origin_rejected" }, { status: 403 });
      }
    })
    .onError(({ error, set }) => {
      if (error instanceof RelayRegistryError) {
        set.status = error.code === "host_not_found" ? 404 : 409;
        return { code: error.code };
      }
      if (error instanceof RelayPairingRateLimitError) {
        return rateLimitedResponse(error.retryAfterSeconds);
      }
      if (error instanceof RelayPairingError) {
        set.status = 404;
        return { code: "pairing_unavailable" };
      }
      if (error instanceof z.ZodError) {
        set.status = 400;
        return { code: "invalid_request" };
      }
      set.status = 503;
      return { code: "relay_unavailable" };
    })
    .get("/health", () => ({ status: "ok" }))
    .get(
      "/assets/portal.js",
      () =>
        new Response(
          Bun.file(new URL("../dist/portal/client.js", import.meta.url)),
          { headers: { "content-type": "text/javascript; charset=utf-8" } }
        )
    )
    .get("/", () => renderPortal(config))
    .get("/sign-in", () => renderPortal(config))
    .get("/pair", () => renderPortal(config, "pair"))
    .get("/pair/sign-in", () => renderPortal(config, "pair-sign-in"))
    .get("/enroll/:id", ({ params }) => {
      z.uuid().parse(params.id);
      return renderPortal(config);
    })
    .all("/api/auth/*", ({ request }) => auth.auth.handler(request))
    .get("/.well-known/openid-configuration", ({ request }) => {
      const target = new URL(
        `${config.issuer}/.well-known/openid-configuration`
      );
      return auth.auth.handler(
        new Request(target.toString(), { headers: request.headers })
      );
    })
    .get("/v1/hosts", async ({ request, set }) => {
      const session = await account(request);
      if (!session) {
        set.status = 401;
        return { code: "unauthorized" };
      }
      const budget = await sharedRateLimiter.consume(
        RELAY_RATE_POLICIES.hostDirectoryAccount,
        session.user.id
      );
      if (!budget.allowed) {
        return rateLimitedResponse(budget.retryAfterSeconds);
      }
      const hosts = await registry.listHosts(session.user.id);
      return {
        hosts: hosts.map((host) => ({
          hostId: host.host_id,
          hostname: host.hostname,
          label: host.label,
          online: host.online,
          state: host.state,
          lastSeenAt: host.lastSeenAt?.getTime() ?? null,
        })),
      };
    })
    .delete("/v1/hosts/:id", async ({ request, params, set }) => {
      const session = await account(request);
      if (!session) {
        set.status = 401;
        return { code: "unauthorized" };
      }
      const budget = await sharedRateLimiter.consume(
        RELAY_RATE_POLICIES.hostRemovalAccount,
        session.user.id
      );
      if (!budget.allowed) {
        return rateLimitedResponse(budget.retryAfterSeconds);
      }
      await enrollment.revokeHost(session.user.id, z.uuid().parse(params.id));
      return { revoked: true };
    })
    .post("/v1/enrollments", async ({ body, request }) => {
      if (config.enrollmentMode === "paused") {
        return Response.json({ code: "enrollment_paused" }, { status: 503 });
      }
      const input = relayEnrollmentRequestSchema.parse(body);
      const source = request.headers.get("x-real-ip") ?? "unknown";
      for (const [policy, principal] of [
        [RELAY_RATE_POLICIES.enrollmentSource, source],
        [RELAY_RATE_POLICIES.enrollmentHost, input.hostId],
      ] as const) {
        const budget = await sharedRateLimiter.consume(policy, principal);
        if (!budget.allowed) {
          return rateLimitedResponse(budget.retryAfterSeconds);
        }
      }
      return await enrollment.begin(input);
    })
    .post("/v1/enrollments/poll", ({ body }) => enrollment.poll(body))
    .post("/v1/enrollments/ack", ({ body }) => enrollment.poll(body, true))
    .post("/v1/pairing/continuations", ({ body, request }) =>
      pairing.createContinuation(
        body,
        request.headers.get("x-real-ip") ?? "unknown"
      )
    )
    .post("/v1/pairing/claim", async ({ body, request, set }) => {
      const session = await account(request);
      if (!session) {
        set.status = 401;
        return { code: "unauthorized" };
      }
      return pairing.claim(body, session.user.id);
    })
    .post("/v1/hosts/pairing", ({ body }) => pairing.createIntent(body))
    .post("/v1/hosts/presence", ({ body }) => pairing.recordPresence(body))
    .post("/v1/hosts/pairing/verify", ({ body }) => pairing.verifyHandoff(body))
    .post("/v1/hosts/pairing/complete", ({ body }) =>
      pairing.completeHandoff(body)
    )
    .get("/v1/enrollments/:id", async ({ request, params, set }) => {
      if (!(await account(request))) {
        set.status = 401;
        return { code: "unauthorized" };
      }
      return enrollment.describe(params.id);
    })
    .post("/v1/enrollments/:id/approve", async ({ request, params, set }) => {
      const session = await account(request);
      if (!session) {
        set.status = 401;
        return { code: "unauthorized" };
      }
      if (Date.now() - session.session.createdAt.getTime() > 600_000) {
        set.status = 403;
        return { code: "reauthentication_required" };
      }
      if (config.enrollmentMode === "paused") {
        set.status = 503;
        return { code: "enrollment_paused" };
      }
      const budget = await sharedRateLimiter.consume(
        RELAY_RATE_POLICIES.hostApprovalAccount,
        session.user.id
      );
      if (!budget.allowed) {
        return rateLimitedResponse(budget.retryAfterSeconds);
      }
      const status = await enrollment.approve(
        params.id,
        session.user.id,
        request.headers
      );
      if (status === "provisioning") {
        set.status = 202;
      }
      return { approved: true, status };
    });
}
