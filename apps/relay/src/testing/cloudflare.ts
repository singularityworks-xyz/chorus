import { expect } from "bun:test";
import { z } from "zod";
import { CloudflareTunnelProvider } from "../cloudflare/provider";

export const tunnelId = "22222222-2222-4222-8222-222222222222";

const tunnelRequest = z.object({
  name: z.string(),
  config_src: z.literal("cloudflare"),
});
const dnsRequest = z.object({
  comment: z.string(),
  content: z.string(),
  name: z.string(),
  proxied: z.boolean(),
  ttl: z.number().optional(),
  type: z.string(),
});

type FixtureRecord = z.infer<typeof dnsRequest> & { id: string };

type LostResponse = "createTunnel" | "createDns" | "getToken" | "deleteDns";

export function createCloudflareFixture(lostResponses: LostResponse[] = []) {
  const failures = new Set(lostResponses);
  function loseResponse(operation: LostResponse) {
    if (failures.delete(operation)) {
      throw new Error(`simulated lost response to ${operation}`);
    }
  }
  let tunnel: { id: string; name: string } | null = null;
  let records: FixtureRecord[] = [];
  const calls: Array<{ body: string; method: string; path: string }> = [];
  const fetcher = async (
    input: string | URL | Request,
    init?: RequestInit
  ): Promise<Response> => {
    await Promise.resolve();
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : "";
    calls.push({ body, method, path: `${url.pathname}${url.search}` });
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer private-token"
    );
    switch (`${method} ${url.pathname.split("/").at(-1)}`) {
      case "GET cfd_tunnel": {
        return Response.json({
          result: tunnel ? [tunnel] : [],
          result_info: { total_pages: 1 },
          success: true,
        });
      }
      case "POST cfd_tunnel": {
        const request = tunnelRequest.parse(JSON.parse(body));
        tunnel = { id: tunnelId, name: request.name };
        loseResponse("createTunnel");
        return Response.json({ result: tunnel, success: true });
      }
      case "PUT configurations": {
        return Response.json({ result: JSON.parse(body), success: true });
      }
      case "GET dns_records": {
        const name = url.searchParams.get("name");
        return Response.json({
          result: records.filter((record) => record.name === name),
          result_info: { total_pages: 1 },
          success: true,
        });
      }
      case "POST dns_records": {
        const record = dnsRequest.parse(JSON.parse(body));
        records = [{ ...record, id: "dns-record-1" }];
        loseResponse("createDns");
        return Response.json({ result: records[0], success: true });
      }
      case "GET token": {
        loseResponse("getToken");
        return Response.json({
          result: "opaque-tunnel-token",
          success: true,
        });
      }
      case "DELETE dns-record-1": {
        records = [];
        loseResponse("deleteDns");
        return Response.json({ result: {}, success: true });
      }
      case "DELETE connections": {
        return Response.json({ result: null, success: true });
      }
      case `DELETE ${tunnelId}`: {
        tunnel = null;
        return Response.json({ result: {}, success: true });
      }
      default:
        return Response.json(
          { success: false, errors: [{ code: 1000 }] },
          { status: 400 }
        );
    }
  };
  const provider = new CloudflareTunnelProvider({
    accountId: "a".repeat(32),
    apiToken: "private-token",
    fetcher,
    hostsDomain: "hosts.example.net",
    zoneDomain: "example.net",
    zoneId: "b".repeat(32),
  });
  return {
    calls,
    provider,
    get tunnel() {
      return tunnel;
    },
    get records() {
      return records;
    },
    set records(value: FixtureRecord[]) {
      records = value;
    },
  };
}
