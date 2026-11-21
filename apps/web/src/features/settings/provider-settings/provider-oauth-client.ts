import {
  opencodeProviderOauthCompleteResponseSchema,
  opencodeProviderOauthMethodsSchema,
  opencodeProviderOauthStartResponseSchema,
} from "@chorus/contracts";
import { postLocalProviderAction } from "../settings-client";

const OAUTH_REQUEST_TIMEOUT_MS = 20_000;
const POLL_INTERVAL_MS = 1000;

class ProviderOauthError extends Error {}

export function providerOauthErrorMessage(error: unknown) {
  return error instanceof ProviderOauthError
    ? error.message
    : "Could not continue signing in. Try again.";
}

async function postOauthAction(
  action: "methods" | "start" | "complete",
  input: object,
  signal: AbortSignal
): Promise<unknown> {
  const response = await postLocalProviderAction(
    `/api/opencode/provider-oauth-${action}`,
    input,
    AbortSignal.any([signal, AbortSignal.timeout(OAUTH_REQUEST_TIMEOUT_MS)])
  );
  const payload: unknown = await response.json();
  if (!response.ok) {
    const code =
      payload && typeof payload === "object" && "code" in payload
        ? payload.code
        : undefined;
    if (code === "provider_oauth_in_progress") {
      throw new ProviderOauthError(
        "A sign-in is already in progress for this provider. Finish it or wait for it to expire."
      );
    }
    if (code === "provider_oauth_inputs_invalid") {
      throw new ProviderOauthError("Check the sign-in details and try again.");
    }
    throw new ProviderOauthError("Could not continue signing in. Try again.");
  }
  return payload;
}

export async function fetchProviderOauthMethods(
  providerID: string,
  signal: AbortSignal
) {
  const payload = await postOauthAction("methods", { providerID }, signal);
  return opencodeProviderOauthMethodsSchema.parse(payload).methods;
}

export async function startProviderOauth(
  input: {
    inputs: Record<string, string>;
    method: number;
    providerID: string;
  },
  signal: AbortSignal
) {
  const payload = await postOauthAction("start", input, signal);
  return opencodeProviderOauthStartResponseSchema.parse(payload);
}

async function completeProviderOauth(
  input: { attemptID: string; cancel?: true; code?: string },
  signal: AbortSignal
) {
  const payload = await postOauthAction("complete", input, signal);
  return opencodeProviderOauthCompleteResponseSchema.parse(payload);
}

export async function waitForProviderOauth(
  input: Parameters<typeof completeProviderOauth>[0],
  signal: AbortSignal
) {
  let result = await completeProviderOauth(input, signal);
  while (result.kind === "pending") {
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    signal.throwIfAborted();
    result = await completeProviderOauth(
      { attemptID: input.attemptID },
      signal
    );
  }
  return result;
}
