import {
  isLocalHttpOrigin,
  LOCAL_PROVIDER_ORIGIN_HEADER,
} from "@chorus/contracts";
import type { z } from "zod";
import { isLoopbackAddress } from "../auth/local-access";
import { clientIp } from "../auth/routes";

export async function parseLocalProviderJson<T>(
  request: Request,
  server: Parameters<typeof clientIp>[0] | undefined,
  schema: z.ZodType<T>
): Promise<T | Response> {
  const headers = { "cache-control": "no-store" };
  if (
    !(
      isLoopbackAddress(clientIp(server ?? null, request)) &&
      isLocalHttpOrigin(new URL(request.url).origin) &&
      isLocalHttpOrigin(request.headers.get(LOCAL_PROVIDER_ORIGIN_HEADER)) &&
      !request.headers.has("origin")
    )
  ) {
    return Response.json(
      { code: "local_provider_request_required" },
      { headers, status: 403 }
    );
  }
  const result = schema.safeParse(await request.json().catch(() => null));
  if (!result.success) {
    return Response.json({ code: "invalid_request" }, { headers, status: 400 });
  }
  return result.data;
}
