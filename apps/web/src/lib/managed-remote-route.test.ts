import { describe, expect, test } from "bun:test";
import { rejectManagedHostControl } from "./managed-remote-route";

describe("managed remote host controls", () => {
  test("rejects host management from a Cloudflare public route", async () => {
    const response = rejectManagedHostControl(
      new Request("https://host.example/api/hosting/remote", {
        headers: { "x-chorus-remote-ingress": "cloudflare" },
      })
    );

    expect(response?.status).toBe(404);
    expect(response?.headers.get("cache-control")).toBe("no-store");
    expect(await response?.json()).toEqual({ code: "not_found" });
  });

  test("leaves local and legacy frp controls available", () => {
    const request = new Request("https://host.example/api/hosting/remote", {
      headers: { "x-chorus-remote-ingress": "frp" },
    });

    expect(rejectManagedHostControl(request)).toBeNull();
    expect(rejectManagedHostControl(new Request(request.url))).toBeNull();
  });
});
