import { describe, expect, test } from "bun:test";
import { POST } from "./route";

describe("managed remote login boundary", () => {
  test("does not forward login credentials from Cloudflare ingress", async () => {
    const response = await POST(
      new Request("https://host.example/api/auth/login", {
        body: JSON.stringify({ token: "reusable-secret" }),
        headers: {
          "content-type": "application/json",
          "x-chorus-remote-ingress": "cloudflare",
        },
        method: "POST",
      })
    );

    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ code: "not_found" });
  });
});
