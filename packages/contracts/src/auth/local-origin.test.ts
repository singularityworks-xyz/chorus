import { expect, test } from "bun:test";
import { isLocalHttpOrigin } from "./local-origin";

test("accepts canonical HTTP origins with a loopback hostname", () => {
  for (const origin of [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://127.1.2.3",
    "https://[::1]:3000",
  ]) {
    expect(isLocalHttpOrigin(origin)).toBe(true);
  }
});

test("rejects remote hosts, non-HTTP schemes, and URLs with extra components", () => {
  for (const origin of [
    null,
    "null",
    "127.0.0.1",
    "https://localhost.example.com",
    "http://127.0.0.1.example.com",
    "http://192.168.1.1",
    "http://127.0.0.1:3000/path",
    "http://user@localhost",
    "ftp://localhost",
  ]) {
    expect(isLocalHttpOrigin(origin)).toBe(false);
  }
});
