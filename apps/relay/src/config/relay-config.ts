import { relayOperatorConfigSchema } from "@chorus/contracts";
import { z } from "zod";

const CLOUDFLARE_ID_PATTERN = /^[a-f0-9]{32}$/i;
const CLOUDFLARE_DOMAIN_PATTERN =
  /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;

const commonConfigSchema = relayOperatorConfigSchema.extend({
  authSecret: z.string().min(32),
  databaseUrl: z
    .url()
    .refine(
      (value) =>
        value.startsWith("postgres:") || value.startsWith("postgresql:")
    ),
  githubClientId: z.string().min(1),
  githubClientSecret: z.string().min(1),
  googleClientId: z.string().min(1),
  googleClientSecret: z.string().min(1),
  maxOnlineHosts: z.coerce.number().int().min(1).max(1000),
  maxHostsPerAccount: z.coerce.number().int().min(1).max(20),
  maxCloudflareTunnels: z.coerce.number().int().min(1).max(1000),
  maxPendingEnrollments: z.coerce.number().int().min(1).max(10_000),
  enrollmentMode: z.enum(["open", "paused"]),
  turnstileSecret: z.string().min(1),
  turnstileSiteKey: z.string().min(1),
});

const cloudflareConfigSchema = {
  cloudflareAccountId: z.string().regex(CLOUDFLARE_ID_PATTERN),
  cloudflareApiToken: z.string().min(1),
  cloudflareZoneDomain: z
    .string()
    .min(4)
    .max(253)
    .regex(CLOUDFLARE_DOMAIN_PATTERN),
  cloudflareZoneId: z.string().regex(CLOUDFLARE_ID_PATTERN),
};

const schema = z
  .discriminatedUnion("ingressProvider", [
    commonConfigSchema.extend({
      ingressProvider: z.literal("frp"),
      cloudflareAccountId: z.string().regex(CLOUDFLARE_ID_PATTERN).optional(),
      cloudflareApiToken: z.string().min(1).optional(),
      cloudflareZoneDomain: z
        .string()
        .min(4)
        .max(253)
        .regex(CLOUDFLARE_DOMAIN_PATTERN)
        .optional(),
      cloudflareZoneId: z.string().regex(CLOUDFLARE_ID_PATTERN).optional(),
    }),
    commonConfigSchema.extend({
      ingressProvider: z.literal("cloudflare"),
      ...cloudflareConfigSchema,
    }),
  ])
  .superRefine((config, context) => {
    if (config.ingressProvider !== "cloudflare") {
      const cloudflareFields = [
        config.cloudflareAccountId,
        config.cloudflareApiToken,
        config.cloudflareZoneDomain,
        config.cloudflareZoneId,
      ];
      const configuredCount = cloudflareFields.filter(Boolean).length;
      if (configuredCount !== 0 && configuredCount !== 4) {
        context.addIssue({
          code: "custom",
          message: "Cloudflare provider settings must be complete",
          path: ["cloudflareApiToken"],
        });
      }
    }
    if (
      config.cloudflareZoneDomain &&
      config.hostsDomain !== config.cloudflareZoneDomain &&
      !config.hostsDomain.endsWith(`.${config.cloudflareZoneDomain}`)
    ) {
      context.addIssue({
        code: "custom",
        message: "Cloudflare zone must cover the host domain",
        path: ["cloudflareZoneDomain"],
      });
    }
  });

export function loadRelayConfig(
  env: Record<string, string | undefined> = process.env
) {
  const ingressProvider = env.RELAY_INGRESS_PROVIDER ?? "frp";
  const parsed = schema.safeParse({
    accountOrigin: env.RELAY_ACCOUNT_ORIGIN,
    authSecret: env.RELAY_AUTH_SECRET,
    databaseUrl: env.RELAY_DATABASE_URL,
    githubClientId: env.RELAY_GITHUB_CLIENT_ID,
    githubClientSecret: env.RELAY_GITHUB_CLIENT_SECRET,
    googleClientId: env.RELAY_GOOGLE_CLIENT_ID,
    googleClientSecret: env.RELAY_GOOGLE_CLIENT_SECRET,
    hostsDomain: env.RELAY_HOSTS_DOMAIN,
    tunnelOrigin: env.RELAY_TUNNEL_ORIGIN,
    maxOnlineHosts: env.RELAY_MAX_ONLINE_HOSTS ?? 100,
    maxHostsPerAccount: env.RELAY_MAX_HOSTS_PER_ACCOUNT ?? 3,
    maxCloudflareTunnels: env.RELAY_MAX_CLOUDFLARE_TUNNELS ?? 150,
    maxPendingEnrollments: env.RELAY_MAX_PENDING_ENROLLMENTS ?? 300,
    enrollmentMode:
      env.RELAY_ENROLLMENT_MODE ??
      (ingressProvider === "cloudflare" ? "paused" : "open"),
    ingressProvider,
    cloudflareAccountId: env.RELAY_CLOUDFLARE_ACCOUNT_ID,
    cloudflareApiToken: env.RELAY_CLOUDFLARE_API_TOKEN,
    cloudflareZoneDomain: env.RELAY_CLOUDFLARE_ZONE_DOMAIN,
    cloudflareZoneId: env.RELAY_CLOUDFLARE_ZONE_ID,
    turnstileSecret: env.RELAY_TURNSTILE_SECRET,
    turnstileSiteKey: env.RELAY_TURNSTILE_SITE_KEY,
  });
  if (!parsed.success) {
    throw new Error(
      `Invalid relay configuration: ${[...new Set(parsed.error.issues.map((issue) => issue.path.join(".")))].join(", ")}`
    );
  }
  const config = parsed.data;
  if (
    new URL(config.accountOrigin).hostname.endsWith(`.${config.hostsDomain}`) ||
    new URL(config.accountOrigin).hostname === config.hostsDomain
  ) {
    throw new Error(
      "Relay account and untrusted host origins must be isolated"
    );
  }
  return {
    ...config,
    issuer: `${config.accountOrigin}/api/auth`,
    tunnelAudience: `${config.accountOrigin}/tunnel`,
  };
}

export type RelayConfig = ReturnType<typeof loadRelayConfig>;
