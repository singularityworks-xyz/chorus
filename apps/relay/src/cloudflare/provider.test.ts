import { describe, expect, test } from "bun:test";
import { createCloudflareFixture, tunnelId } from "../testing/cloudflare";

const hostId = "11111111-1111-4111-8111-111111111111";
const hostname = `h-${hostId.replaceAll("-", "")}.hosts.example.net`;

describe("Cloudflare tunnel provisioning", () => {
  test("creates a deterministic tunnel, route, and proxied hostname idempotently", async () => {
    const testFixture = createCloudflareFixture();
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
    const testFixture = createCloudflareFixture(["createTunnel"]);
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
    const testFixture = createCloudflareFixture();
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
    const testFixture = createCloudflareFixture();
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
