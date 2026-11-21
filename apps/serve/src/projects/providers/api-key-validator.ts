interface ApiKeyVerifier {
  headers: (key: string) => Record<string, string>;
  url: string;
}

function bearerHeaders(key: string) {
  return { authorization: `Bearer ${key}` };
}

const verifiers = new Map<string, ApiKeyVerifier>([
  [
    "anthropic",
    {
      headers: (key) => ({
        ...bearerHeaders(key),
        "anthropic-version": "2026-10-21",
      }),
      url: "https://api.anthropic.com/v1/models?limit=1",
    },
  ],
  [
    "openai",
    {
      headers: bearerHeaders,
      url: "https://api.openai.com/v1/models",
    },
  ],
  [
    "openrouter",
    {
      headers: bearerHeaders,
      url: "https://openrouter.ai/api/v1/key",
    },
  ],
]);

export function hasApiKeyVerifier(providerID: string): boolean {
  return verifiers.has(providerID);
}

export async function validateProviderApiKey(
  { providerID, key }: { providerID: string; key: string },
  request: (url: string, init: RequestInit) => Promise<Response> = fetch
): Promise<"valid" | "invalid" | "unavailable" | "unsupported"> {
  const verifier = verifiers.get(providerID);
  if (!verifier) {
    return "unsupported";
  }

  try {
    const response = await request(verifier.url, {
      headers: verifier.headers(key),
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    await response.body?.cancel().catch(() => undefined);
    if (response.ok) {
      return "valid";
    }
    if (response.status === 401 || response.status === 403) {
      return "invalid";
    }
  } catch {
    return "unavailable";
  }
  return "unavailable";
}
