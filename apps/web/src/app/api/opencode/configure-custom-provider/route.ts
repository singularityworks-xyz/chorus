import { opencodeConfigureCustomProviderInputSchema } from "@chorus/contracts";
import { proxyLocalProviderJson } from "@/lib/chorus-serve";

export function POST(request: Request) {
  return proxyLocalProviderJson(
    request,
    "/opencode/configure-custom-provider",
    opencodeConfigureCustomProviderInputSchema
  );
}
