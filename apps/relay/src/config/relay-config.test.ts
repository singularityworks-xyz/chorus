import { describe, expect, test } from "bun:test";
import { testEnvironment } from "../testing/config";
import { loadRelayConfig } from "./relay-config";

describe("relay configuration", () => {
  test("requires secure isolated origins and bounded launch capacity", () => {
    expect(loadRelayConfig(testEnvironment).maxOnlineHosts).toBe(100);
    expect(loadRelayConfig(testEnvironment).maxCloudflareTunnels).toBe(150);
    expect(loadRelayConfig(testEnvironment).maxPendingEnrollments).toBe(300);
    for (const override of [
      { RELAY_ACCOUNT_ORIGIN: "http://accounts.example.com" },
      { RELAY_ACCOUNT_ORIGIN: "https://accounts.example.com/path" },
      { RELAY_ACCOUNT_ORIGIN: "https://other.hosts.example.net" },
      { RELAY_HOSTS_DOMAIN: "*.example.net" },
      { RELAY_MAX_ONLINE_HOSTS: "10001" },
      { RELAY_MAX_HOSTS_PER_ACCOUNT: "0" },
      { RELAY_MAX_CLOUDFLARE_TUNNELS: "1001" },
      { RELAY_MAX_PENDING_ENROLLMENTS: "10001" },
    ]) {
      expect(() =>
        loadRelayConfig({ ...testEnvironment, ...override })
      ).toThrow();
    }
  });

  test("configuration errors never echo credential values", () => {
    try {
      loadRelayConfig({
        ...testEnvironment,
        RELAY_DATABASE_URL: "invalid-private-value",
      });
      throw new Error("configuration unexpectedly accepted");
    } catch (error) {
      expect(String(error)).toContain("databaseUrl");
      expect(String(error)).not.toContain("invalid-private-value");
    }
  });

  test("requires a complete Cloudflare provider configuration when selected", () => {
    const cloudflareEnvironment = {
      ...testEnvironment,
      RELAY_CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
      RELAY_CLOUDFLARE_API_TOKEN: "private-cloudflare-token",
      RELAY_CLOUDFLARE_ZONE_DOMAIN: "example.net",
      RELAY_CLOUDFLARE_ZONE_ID: "b".repeat(32),
      RELAY_INGRESS_PROVIDER: "cloudflare",
    };
    expect(loadRelayConfig(testEnvironment).enrollmentMode).toBe("open");
    expect(loadRelayConfig(cloudflareEnvironment).enrollmentMode).toBe(
      "paused"
    );
    expect(
      loadRelayConfig({
        ...cloudflareEnvironment,
        RELAY_ENROLLMENT_MODE: "open",
      }).enrollmentMode
    ).toBe("open");
    expect(loadRelayConfig(cloudflareEnvironment).ingressProvider).toBe(
      "cloudflare"
    );
    for (const override of [
      { RELAY_CLOUDFLARE_API_TOKEN: undefined },
      { RELAY_CLOUDFLARE_ZONE_DOMAIN: "example.org" },
      { RELAY_CLOUDFLARE_ZONE_ID: "invalid" },
    ]) {
      expect(() =>
        loadRelayConfig({ ...cloudflareEnvironment, ...override })
      ).toThrow();
    }
    try {
      loadRelayConfig({
        ...cloudflareEnvironment,
        RELAY_CLOUDFLARE_API_TOKEN: undefined,
      });
    } catch (error) {
      expect(String(error)).not.toContain("private-cloudflare-token");
    }
  });
});
