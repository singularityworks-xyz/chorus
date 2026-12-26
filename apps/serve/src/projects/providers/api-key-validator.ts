import { z } from "zod";
import {
  type ApiKeyProbe,
  type ApiKeyTarget,
  getApiKeyTarget,
} from "./api-key-targets";

type Validation = "valid" | "invalid" | "unavailable" | "unsupported";
type ProbeResult = "accepted" | "denied" | "missing" | "unavailable";
type RequestProbe = (url: string, init: RequestInit) => Promise<Response>;
type InferenceTarget = NonNullable<
  Extract<ApiKeyTarget, { kind: "compare" }>["inference"]
>;

const probeTimeoutMs = 5000;
const maxProbeResponseBytes = 4 * 1024 * 1024;
const testPrompt = "Reply OK.";
const message = { content: testPrompt, role: "user" };
const googleKeyError = z.object({
  error: z.object({
    details: z.array(z.object({ reason: z.string().optional() })),
  }),
});

function getHeaders(
  auth: ApiKeyProbe["auth"],
  key: string
): Record<string, string> {
  switch (auth) {
    case "anthropic":
      return {
        "anthropic-version": "2026-10-21",
        authorization: `Bearer ${key}`,
      };
    case "anthropic-compatible":
      return { "anthropic-version": "2023-06-01", "x-api-key": key };
    case "google":
      return { "x-goog-api-key": key };
    case "bearer":
      return { authorization: `Bearer ${key}` };
    default:
      return auth satisfies never;
  }
}

function modelProbe({ format, model, url }: InferenceTarget): ApiKeyProbe {
  switch (format) {
    case "chat":
      return {
        auth: "bearer",
        body: JSON.stringify({ model, messages: [message], max_tokens: 1 }),
        response: z.object({
          choices: z
            .array(
              z.object({ message: z.object({ role: z.literal("assistant") }) })
            )
            .min(1),
        }),
        url,
      };
    case "messages":
      return {
        auth: "anthropic-compatible",
        body: JSON.stringify({ model, messages: [message], max_tokens: 1 }),
        response: z.object({
          type: z.literal("message"),
          content: z.array(z.unknown()),
        }),
        url,
      };
    case "responses":
      return {
        auth: "bearer",
        body: JSON.stringify({
          model,
          input: testPrompt,
          max_output_tokens: 16,
          store: false,
        }),
        response: z.object({
          id: z.string(),
          object: z.literal("response"),
          output: z.array(z.unknown()),
        }),
        url,
      };
    default:
      return format satisfies never;
  }
}

async function readProbeJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) {
    return;
  }
  const decoder = new TextDecoder();
  let bytesRead = 0;
  let json = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      bytesRead += value.byteLength;
      if (bytesRead > maxProbeResponseBytes) {
        await reader.cancel();
        return;
      }
      json += decoder.decode(value, { stream: true });
    }
    return JSON.parse(json + decoder.decode());
  } finally {
    reader.releaseLock();
  }
}

async function inspectProbeResponse(
  response: Response,
  probe: ApiKeyProbe,
  invalidBody?: z.ZodType
): Promise<ProbeResult> {
  if (response.ok || (probe.auth === "google" && response.status === 400)) {
    const body = await readProbeJson(response);
    if (response.status === 400) {
      const error = googleKeyError.safeParse(body);
      return error.success &&
        error.data.error.details.some(
          ({ reason }) =>
            reason === "API_KEY_INVALID" || reason === "API_KEY_EXPIRED"
        )
        ? "denied"
        : "unavailable";
    }
    if (invalidBody?.safeParse(body).success) {
      return "denied";
    }
    return probe.response.safeParse(body).success ? "accepted" : "unavailable";
  }

  await response.body?.cancel();
  if ([401, 403, 498].includes(response.status)) {
    return "denied";
  }
  if ([404, 405, 501].includes(response.status)) {
    return "missing";
  }
  return "unavailable";
}

async function runProbe(
  probe: ApiKeyProbe,
  key: string,
  request: RequestProbe,
  invalidBody?: z.ZodType,
  redirect: RequestInit["redirect"] = "error"
): Promise<ProbeResult> {
  const headers = getHeaders(probe.auth, key);
  try {
    const response = await request(probe.url, {
      body: probe.body,
      headers: probe.body
        ? { ...headers, "content-type": "application/json" }
        : headers,
      method: probe.body ? "POST" : "GET",
      redirect,
      signal: AbortSignal.timeout(probeTimeoutMs),
    });
    return await inspectProbeResponse(response, probe, invalidBody);
  } catch {
    return "unavailable";
  }
}

function validationFromProbe(
  result: ProbeResult
): Exclude<Validation, "unsupported"> {
  switch (result) {
    case "accepted":
      return "valid";
    case "denied":
      return "invalid";
    default:
      return "unavailable";
  }
}

async function validateByComparison(
  target: Extract<ApiKeyTarget, { kind: "compare" }>,
  key: string,
  request: RequestProbe,
  redirect: RequestInit["redirect"] = "error"
): Promise<Exclude<Validation, "unsupported">> {
  // An endpoint that accepts arbitrary credentials cannot prove that a key works.
  const invalidKey = `sk-chorus-control-${crypto.randomUUID()}`;
  if (target.probe) {
    const [submitted, control] = await Promise.all([
      runProbe(target.probe, key, request, undefined, redirect),
      runProbe(target.probe, invalidKey, request, undefined, redirect),
    ]);
    if (
      submitted === "denied" ||
      (submitted === "accepted" && control === "denied")
    ) {
      return validationFromProbe(submitted);
    }
    if (submitted === "unavailable" || control === "unavailable") {
      return "unavailable";
    }
  }

  if (target.inference) {
    const probe = modelProbe(target.inference);
    if ((await runProbe(probe, invalidKey, request)) === "denied") {
      return validationFromProbe(await runProbe(probe, key, request));
    }
  }
  return "unavailable";
}

export function hasApiKeyVerifier(providerID: string): boolean {
  return getApiKeyTarget(providerID) !== undefined;
}

export function apiKeyValidationMayUseModel(providerID: string): boolean {
  const target = getApiKeyTarget(providerID);
  return target?.kind === "compare" && target.inference !== undefined;
}

const customModelList = z.object({
  data: z.array(z.object({ id: z.string() })),
});

export function validateCustomProviderApiKey(baseURL: string, key: string) {
  return validateByComparison(
    {
      kind: "compare",
      probe: {
        auth: "bearer",
        response: customModelList,
        url: `${baseURL}/models`,
      },
    },
    key,
    fetch,
    "manual"
  );
}

export async function validateProviderApiKey(
  { providerID, key }: { providerID: string; key: string },
  request: RequestProbe = fetch
): Promise<Validation> {
  const target = getApiKeyTarget(providerID);
  switch (target?.kind) {
    case "authenticated":
      return validationFromProbe(
        await runProbe(target.probe, key, request, target.invalidBody)
      );
    case "compare":
      return validateByComparison(target, key, request);
    default:
      return "unsupported";
  }
}
