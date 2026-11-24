import { describe, expect, test } from "bun:test";
import { isPathAllowedUnauthenticated } from "./guard";

describe("unauthenticated host pairing routes", () => {
  test("allows only the pairing page and its same-origin handoff post", () => {
    expect(isPathAllowedUnauthenticated("/auth/pairing", "GET")).toBe(true);
    expect(isPathAllowedUnauthenticated("/auth/pairing/redeem", "POST")).toBe(
      true
    );
    expect(isPathAllowedUnauthenticated("/auth/pairing", "POST")).toBe(false);
    expect(isPathAllowedUnauthenticated("/auth/pairing/redeem", "GET")).toBe(
      false
    );
  });
});
