import { proxyChorusJson } from "@/lib/chorus-serve";
import { rejectManagedHostControl } from "@/lib/managed-remote-route";

export function POST(request: Request) {
  const denied = rejectManagedHostControl(request);
  if (denied) {
    return denied;
  }
  return proxyChorusJson("/hosting/remote/pairing", {
    method: "POST",
    body: "{}",
  });
}
