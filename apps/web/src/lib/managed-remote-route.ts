import { REMOTE_INGRESS_HEADER } from "@chorus/contracts";

export function rejectManagedHostControl(request: Request): Response | null {
  if (request.headers.get(REMOTE_INGRESS_HEADER) !== "cloudflare") {
    return null;
  }

  return Response.json(
    { code: "not_found" },
    { status: 404, headers: { "cache-control": "no-store" } }
  );
}
