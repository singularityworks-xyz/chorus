import { opencodeProviderOauthCompleteInputSchema } from "@chorus/contracts";
import { proxyLocalProviderJson } from "@/lib/chorus-serve";

export function POST(request: Request) {
  return proxyLocalProviderJson(
    request,
    "/opencode/provider-oauth-complete",
    opencodeProviderOauthCompleteInputSchema
  );
}
