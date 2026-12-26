import { hostEnrollmentBeginSchema } from "@chorus/contracts";
import { proxyChorusJson } from "@/lib/chorus-serve";
import { rejectManagedHostControl } from "@/lib/managed-remote-route";

export async function POST(request: Request) {
  const denied = rejectManagedHostControl(request);
  if (denied) {
    return denied;
  }
  const body = hostEnrollmentBeginSchema.safeParse(
    await request.json().catch(() => null)
  );
  if (!body.success) {
    return Response.json({ code: "invalid_request" }, { status: 422 });
  }
  return proxyChorusJson("/hosting/remote/enrollment", {
    method: "POST",
    body: JSON.stringify(body.data),
  });
}
