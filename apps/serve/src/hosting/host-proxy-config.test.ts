import { describe, expect, test } from "bun:test";
import { createHostProxyConfig } from "./host-proxy-config";

const options = {
  accountOrigin: "https://accounts.example.com",
  hostId: crypto.randomUUID(),
  hostname: "h-test.hosts.example.com",
  servePort: 2000,
  webPort: 3000,
  httpsPort: 2443,
  acmePort: 2080,
};

describe("user host TLS endpoint", () => {
  test("isolates listeners, local bootstrap, origins, certificates, and relay probes", () => {
    const text = createHostProxyConfig(options);
    expect(text).toContain("admin off");
    expect(text).toContain("order respond before redir");
    expect(text).toContain("default_bind 127.0.0.1");
    expect(text).toContain("http://h-test.hosts.example.com");
    expect(text).toContain("https://h-test.hosts.example.com");
    expect(text).toContain("strict_sni_host on");
    expect(text).toContain("respond @bootstrap 403");
    expect(text).toContain("respond @foreign_origin 403");
    expect(text).not.toContain("@blocked_managed_routes");
    expect(text).toContain("header_up -x-chorus-remote-ingress");
    expect(text).toContain("disable_tlsalpn_challenge");
    expect(text).toContain("handle /auth/relay-probe");
    expect(text).toContain("127.0.0.1:3000");
    expect(text).not.toContain("tls internal");
  });

  test("rejects configuration injection and conflicting listeners", () => {
    expect(() =>
      createHostProxyConfig({
        ...options,
        hostname: "example.com\nadmin :9999",
      })
    ).toThrow();
    expect(() =>
      createHostProxyConfig({ ...options, hostId: "broken" })
    ).toThrow();
    expect(() =>
      createHostProxyConfig({ ...options, acmePort: options.httpsPort })
    ).toThrow();
    expect(() => createHostProxyConfig({ ...options, webPort: 0 })).toThrow();
  });

  test("Cloudflare ingress blocks legacy login and host management routes", () => {
    const text = createHostProxyConfig({
      ...options,
      ingressProvider: "cloudflare",
    });
    expect(text).toContain(
      "@blocked_managed_routes path /auth/login /api/auth/login /hosting/remote* /api/hosting/remote* /health"
    );
    expect(text).toContain("respond @blocked_managed_routes 404");
    expect(text).toContain(
      'redir @remote_sign_in "https://accounts.example.com/pair" 302'
    );
    expect(text).toContain("header_up x-chorus-remote-ingress cloudflare");
    expect(text).toContain("header_up X-Forwarded-Proto https");
    expect(text).toContain("http://h-test.hosts.example.com {");
    expect(text).not.toContain("https://h-test.hosts.example.com {");
    expect(text).not.toContain("issuer acme");
    expect(text).toContain("@dynamic not path /_next/static/*");
    expect(text).toContain('header @dynamic >Cache-Control "no-store"');
    expect(text).toContain(
      "@wrong_authority not header Host h-test.hosts.example.com"
    );
    expect(text).toContain("respond @wrong_authority 421");
    expect(text).toContain("@serve path /ws /auth/* /voice/*");
    expect(text).not.toContain("@serve path /ws /auth/* /voice/* /health");
  });
});
