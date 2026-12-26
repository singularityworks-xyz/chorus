import { describe, expect, test } from "bun:test";
import { RemoteSocketAdmission } from "./remote-admission";

describe("remote socket admission", () => {
  test("limits each device, releases closed sockets once, and refills attempts", () => {
    let now = 0;
    const admission = new RemoteSocketAdmission(() => now);
    const connections = Array.from({ length: 5 }, () =>
      admission.admit("phone")
    );
    expect(connections.every(Boolean)).toBe(true);
    expect(admission.admit("phone")).toBeNull();
    connections[0]?.();
    connections[0]?.();
    expect(admission.admit("phone")).toBeNull();
    expect(admission.admit("another phone")).not.toBeNull();
    now += 5000;
    expect(admission.admit("phone")).not.toBeNull();
  });

  test("caps a host across independently paired devices", () => {
    const admission = new RemoteSocketAdmission(() => 0);
    const connections = Array.from({ length: 25 }, (_, index) =>
      admission.admit(`device ${Math.floor(index / 5)}`)
    );
    expect(connections.every(Boolean)).toBe(true);
    expect(admission.admit("another device")).toBeNull();
    connections[0]?.();
    expect(admission.admit("another device")).not.toBeNull();
  });
});
