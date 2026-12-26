import { expect, test } from "bun:test";
import { DeviceBudget, remoteMutationClass } from "./device-budget";

test("keeps urgent actions and another device available when a browser spends its ordinary budget", () => {
  const normal = new DeviceBudget(20, 500);
  const priority = new DeviceBudget(5, 3000);
  for (let index = 0; index < 20; index += 1) {
    expect(normal.retryAfter("phone", 0)).toBe(0);
  }
  expect(normal.retryAfter("phone", 0)).toBe(1);
  expect(normal.retryAfter("phone", 500)).toBe(0);
  expect(normal.retryAfter("other phone", 0)).toBe(0);
  expect(remoteMutationClass("POST", "/boards/id/tasks/id/abort")).toBe(
    "priority"
  );
  expect(remoteMutationClass("DELETE", "/auth/devices/id")).toBe("priority");
  expect(remoteMutationClass("POST", "/auth/logout")).toBe("priority");
  expect(remoteMutationClass("POST", "/tasks")).toBe("normal");
  expect(remoteMutationClass("GET", "/tasks")).toBeNull();
  expect(remoteMutationClass("POST", "/auth/device")).toBeNull();
  expect(priority.retryAfter("phone", 0)).toBe(0);
});
