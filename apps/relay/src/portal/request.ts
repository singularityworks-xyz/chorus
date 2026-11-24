import type { z } from "zod";

export function element(id: string): HTMLElement {
  const result = document.getElementById(id);
  if (!result) {
    throw new Error("Connection page is incomplete. Refresh to try again.");
  }
  return result;
}

export function button(id: string): HTMLButtonElement {
  const result = element(id);
  if (!(result instanceof HTMLButtonElement)) {
    throw new Error("Connection control is unavailable.");
  }
  return result;
}

export function message(error: unknown): void {
  element("status").textContent =
    error instanceof Error
      ? error.message
      : "Could not complete this request. Try again.";
}

export class PortalRequestError extends Error {
  readonly status: number;

  constructor(status: number, retryAfter: string | null) {
    super(PortalRequestError.describe(status, retryAfter));
    this.name = "PortalRequestError";
    this.status = status;
  }

  private static describe(status: number, retryAfter: string | null): string {
    switch (status) {
      case 401:
        return "Sign in again to continue.";
      case 403:
        return "Sign out and sign in again before continuing.";
      case 429: {
        const seconds = Number(retryAfter);
        const wait = seconds > 0 ? Math.ceil(seconds) : 60;
        return `Too many attempts. Try again in ${wait} seconds.`;
      }
      default:
        return "Could not complete this request. Try again.";
    }
  }
}

export async function json<S extends z.ZodType>(
  url: string,
  schema: S,
  options: RequestInit = {}
): Promise<z.infer<S>> {
  const response = await fetch(url, {
    ...options,
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
    headers: { "content-type": "application/json", ...options.headers },
  }).catch(() => {
    throw new Error(
      "Could not reach Chorus. Check your connection and try again."
    );
  });
  if (!response.ok) {
    if (response.status === 503) {
      const body: unknown = await response.json().catch(() => null);
      if (
        body &&
        typeof body === "object" &&
        "code" in body &&
        body.code === "enrollment_paused"
      ) {
        throw new Error(
          "New computers are temporarily paused. Try again later."
        );
      }
    }
    throw new PortalRequestError(
      response.status,
      response.headers.get("retry-after")
    );
  }
  return schema.parse(await response.json());
}
