import { z } from "zod";
import { catalogApiKeyTargets } from "./catalog-api-key-targets.generated";

type AuthFormat = "anthropic" | "anthropic-compatible" | "bearer" | "google";

export interface ApiKeyProbe {
  auth: AuthFormat;
  body?: string;
  response: z.ZodType;
  url: string;
}

interface InferenceTarget {
  format: "chat" | "messages" | "responses";
  model: string;
  url: string;
}

export type ApiKeyTarget =
  | { kind: "authenticated"; probe: ApiKeyProbe; invalidBody?: z.ZodType }
  | { kind: "compare"; inference?: InferenceTarget; probe?: ApiKeyProbe };

const model = z.object({ id: z.string() });
const modelList = z.object({ data: z.array(model) });
const creditAmount = z.union([z.number(), z.string().min(1)]);

function authenticated(
  url: string,
  response: z.ZodType = modelList,
  auth: AuthFormat = "bearer"
): ApiKeyTarget {
  return { kind: "authenticated", probe: { auth, response, url } };
}

function compatible(
  base: string,
  format: InferenceTarget["format"],
  modelID: string | null,
  listURL = `${base}/models`
): ApiKeyTarget {
  const auth = format === "messages" ? "anthropic-compatible" : "bearer";
  const path = format === "chat" ? "chat/completions" : format;
  return {
    kind: "compare",
    inference: modelID
      ? { format, model: modelID, url: `${base}/${path}` }
      : undefined,
    probe: { auth, response: modelList, url: listURL },
  };
}

// Models.dev does not describe native API key checks. These use the provider's
// own documented credential or models endpoint and override generic probing.
const overrides = new Map<string, ApiKeyTarget>([
  [
    "aihubmix",
    compatible("https://aihubmix.com/v1", "chat", "gemini-2.5-flash-lite"),
  ],
  [
    "anthropic",
    authenticated(
      "https://api.anthropic.com/v1/models?limit=1",
      modelList,
      "anthropic"
    ),
  ],
  [
    "cerebras",
    compatible("https://api.cerebras.ai/v1", "chat", "qwen-3.8-27b"),
  ],
  [
    "cohere",
    {
      kind: "authenticated",
      invalidBody: z.object({ valid: z.literal(false) }),
      probe: {
        auth: "bearer",
        body: "{}",
        response: z.object({ valid: z.literal(true) }),
        url: "https://api.cohere.com/v1/check-api-key",
      },
    },
  ],
  [
    "deepinfra",
    compatible(
      "https://api.deepinfra.com/v1/openai",
      "chat",
      "Qwen/Qwen3.8-Flash"
    ),
  ],
  [
    "google",
    authenticated(
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1",
      z.object({ models: z.array(z.object({ name: z.string() })) }),
      "google"
    ),
  ],
  ["groq", authenticated("https://api.groq.com/openai/v1/models")],
  [
    "huggingface",
    authenticated(
      "https://huggingface.co/api/whoami-v2",
      z.object({ name: z.string() })
    ),
  ],
  [
    "merge-gateway",
    compatible(
      "https://api-gateway.merge.dev/v1/openai",
      "responses",
      "openai/gpt-4.1-nano",
      "https://api-gateway.merge.dev/v1/models?limit=1"
    ),
  ],
  ["mistral", authenticated("https://api.mistral.ai/v1/models")],
  ["openai", authenticated("https://api.openai.com/v1/models")],
  [
    "openrouter",
    authenticated(
      "https://openrouter.ai/api/v1/key",
      z.object({ data: z.object({ label: z.string() }) })
    ),
  ],
  [
    "perplexity",
    {
      kind: "compare",
      inference: {
        format: "chat",
        model: "sonar",
        url: "https://api.perplexity.ai/chat/completions",
      },
    },
  ],
  [
    "salad-cloud",
    compatible("https://ai.salad.cloud/v1", "chat", "qwen3.6-35b-a3b"),
  ],
  [
    "togetherai",
    authenticated("https://api.together.xyz/v1/models", z.array(model)),
  ],
  [
    "venice",
    {
      kind: "authenticated",
      invalidBody: z.object({
        data: z.object({ accessPermitted: z.literal(false) }),
      }),
      probe: {
        auth: "bearer",
        response: z.object({
          data: z.object({ accessPermitted: z.literal(true) }),
        }),
        url: "https://api.venice.ai/api/v1/api_keys/rate_limits",
      },
    },
  ],
  [
    "vercel",
    authenticated(
      "https://ai-gateway.vercel.sh/v1/credits",
      z.object({ balance: creditAmount, total_used: creditAmount })
    ),
  ],
  [
    "xai",
    {
      kind: "authenticated",
      invalidBody: z.union([
        z.object({ api_key_blocked: z.literal(true) }),
        z.object({ api_key_disabled: z.literal(true) }),
        z.object({ team_blocked: z.literal(true) }),
      ]),
      probe: {
        auth: "bearer",
        response: z.object({ api_key_id: z.string() }),
        url: "https://api.x.ai/v1/api-key",
      },
    },
  ],
]);

const targets = new Map<string, ApiKeyTarget>(
  catalogApiKeyTargets.map(([id, base, format, modelID]) => [
    id,
    compatible(base, format, modelID),
  ])
);

export function getApiKeyTarget(providerID: string): ApiKeyTarget | undefined {
  return overrides.get(providerID) ?? targets.get(providerID);
}
