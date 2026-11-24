import { describe, expect, test } from "bun:test";
import { CloudflareTunnelProvider } from "./provider";

const hostId = "11111111-1111-4111-8111-111111111111";
const tunnelId = "22222222-2222-4222-8222-222222222222";
const hostname = `h-${hostId.replaceAll("-", "")}.hosts.example.net`;

interface FixtureRecord {
  comment: string;
  content: string;
  id: string;
  name: string;
  proxied: boolean;
  ttl?: number;
  type: string;
}

function fixture(options: { loseTunnelCreateResponse?: boolean } = {}) {
  let tunnel: { id: string; name: string } | null = null;
  let records: FixtureRecord[] = [];
  let loseTunnelCreateResponse = options.loseTunnelCreateResponse ?? false;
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
    if (init?.headers instanceof Headers) {
      expect(init.headers.get("authorization")).toBe("Bearer private-token");
    } else {
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer private-token");
    }

    const path = url.pathname;
    if (path.endsWith("/cfd_tunnel") && method === "GET") {
      return Response.json({
        result: tunnel ? [tunnel] : [],
        result_info: { total_pages: 1 },
        success: true,
      });
    }
    if (path.endsWith("/cfd_tunnel") && method === "POST") {
      const request = JSON.parse(body) as { name: string };
      tunnel = { id: tunnelId, name: request.name };
      if (loseTunnelCreateResponse) {
        loseTunnelCreateResponse = false;
        throw new Error("simulated response loss after resource creation");
      }
      return Response.json({ result: tunnel, success: true });
    }
    if (path.endsWith("/configurations") && method === "PUT") {
      return Response.json({ result: JSON.parse(body), success: true });
    }
    if (path.endsWith("/dns_records") && method === "GET") {
      const name = url.searchParams.get("name");
      return Response.json({
        result: records.filter((record) => record.name === name),
        result_info: { total_pages: 1 },
        success: true,
      });
    }
    if (path.endsWith("/dns_records") && method === "POST") {
      const record = JSON.parse(body) as Omit<FixtureRecord, "id">;
      records = [{ ...record, id: "dns-record-1" }];
      return Response.json({ result: records[0], success: true });
    }
    if (path.endsWith("/token") && method === "GET") {
      return Response.json({
        result: "opaque-tunnel-token",
        success: true,
      });
    }
    if (path.endsWith("/dns-record-1") && method === "DELETE") {
      records = [];
      return Response.json({ result: {}, success: true });
    }
    if (path.endsWith("/connections") && method === "DELETE") {
      return Response.json({ result: null, success: true });
    }
    if (path.endsWith(`/${tunnelId}`) && method === "DELETE") {
      tunnel = null;
      return Response.json({ result: {}, success: true });
    }
    return Response.json(
      { success: false, errors: [{ code: 1000 }] },
      { status: 400 }
    );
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
    get records() {
      return records;
    },
    set records(value: FixtureRecord[]) {
      records = value;
    },
  };
}

describe("Cloudflare tunnel provisioning", () => {
  test("creates a deterministic tunnel, route, and proxied hostname idempotently", async () => {
    const testFixture = fixture();
    const result = await testFixture.provider.provision({
      hostId,
      hostname,
      originPort: 2080,
    });

    expect(result).toEqual({
      hostId,
      hostname,
      tunnelId,
      tunnelToken: "opaque-tunnel-token",
    });
    const createCall = testFixture.calls.find(
      (call) => call.method === "POST" && call.path.endsWith("/cfd_tunnel")
    );
    expect(JSON.parse(createCall?.body ?? "{}")).toEqual({
      config_src: "cloudflare",
      name: `chorus-host-${hostId.replaceAll("-", "")}`,
    });
    const configurationCall = testFixture.calls.find(
      (call) => call.method === "PUT" && call.path.endsWith("/configurations")
    );
    expect(JSON.parse(configurationCall?.body ?? "{}")).toEqual({
      config: {
        ingress: [
          {
            hostname,
            originRequest: { httpHostHeader: hostname },
            service: "http://127.0.0.1:2080",
          },
          { service: "http_status:404" },
        ],
      },
    });
    expect(testFixture.records).toEqual([
      {
        comment: `chorus-host:${hostId}`,
        content: `${tunnelId}.cfargotunnel.com`,
        ttl: 1,
        id: "dns-record-1",
        name: hostname,
        proxied: true,
        type: "CNAME",
      },
    ]);

    await testFixture.provider.provision({
      hostId,
      hostname,
      originPort: 2080,
    });
    expect(
      testFixture.calls.filter(
        (call) => call.method === "POST" && call.path.endsWith("/cfd_tunnel")
      )
    ).toHaveLength(1);
    expect(
      testFixture.calls.filter(
        (call) => call.method === "POST" && call.path.endsWith("/dns_records")
      )
    ).toHaveLength(1);
  });

  test("recovers when Cloudflare created the tunnel but its response was lost", async () => {
    const testFixture = fixture({ loseTunnelCreateResponse: true });
    const result = await testFixture.provider.provision({
      hostId,
      hostname,
      originPort: 2080,
    });

    expect(result.tunnelId).toBe(tunnelId);
    expect(
      testFixture.calls.filter(
        (call) => call.method === "POST" && call.path.endsWith("/cfd_tunnel")
      )
    ).toHaveLength(1);
  });

  test("does not take over a hostname already owned by another DNS record", async () => {
    const testFixture = fixture();
    testFixture.records = [
      {
        comment: "manual record",
        content: "192.0.2.4",
        id: "manual-record",
        name: hostname,
        proxied: false,
        type: "A",
      },
    ];
    await expect(
      testFixture.provider.provision({ hostId, hostname, originPort: 2080 })
    ).rejects.toMatchObject({ code: "conflict" });
    expect(
      testFixture.calls.some(
        (call) => call.method === "POST" && call.path.endsWith("/dns_records")
      )
    ).toBe(false);
  });

  test("removes only resources marked as owned by Chorus", async () => {
    const testFixture = fixture();
    await testFixture.provider.provision({
      hostId,
      hostname,
      originPort: 2080,
    });
    const provisionCalls = testFixture.calls.length;
    await testFixture.provider.remove(hostId, hostname);
    expect(testFixture.records).toEqual([]);
    const cleanup = testFixture.calls
      .slice(provisionCalls)
      .filter(({ method }) => method !== "GET");
    expect(
      cleanup.map(({ method, path }) => `${method} ${path.split("/").at(-1)}`)
    ).toEqual([
      "PUT configurations",
      "DELETE connections",
      "DELETE dns-record-1",
      `DELETE ${tunnelId}`,
    ]);
    expect(JSON.parse(cleanup[0]?.body ?? "{}")).toEqual({
      config: { ingress: [{ service: "http_status:404" }] },
    });
    expect(
      testFixture.calls.some(
        (call) => call.method === "DELETE" && call.path.endsWith(`/${tunnelId}`)
      )
    ).toBe(true);
  });
});
