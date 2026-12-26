import { expect } from "@playwright/test";
import type { HostRemoteStatus } from "../packages/contracts/src/relay/contracts";
import { account, host, pair, qr } from "./remote-pairing-fixture";
import { signIn, test } from "./workspace-fixture";

test("Settings replaces the local QR and manual code together without exposing the QR secret in the account link", {
  tag: "@pairing",
}, async ({ page }) => {
  const data: HostRemoteStatus = {
    availability: "available",
    accountOrigin: account,
    challenge: null,
    enrolled: true,
    error: null,
    pairing: null,
    publicOrigin: host,
    state: "ready",
  };
  const requests: unknown[] = [];
  await page.route("**/api/hosting/remote", (route) =>
    route.fulfill({ json: data })
  );
  await page.route("**/api/hosting/remote/pairing", (route) => {
    requests.push(route.request().postDataJSON());
    data.pairing = {
      expiresAt: Date.now() + 120_000,
      manualCode: requests.length === 1 ? "AB12-CD34" : "EF56-GH78",
      qrUrl: requests.length === 1 ? qr : `${pair}#${"Y".repeat(43)}`,
    };
    return route.fulfill({ json: data });
  });
  await signIn(page);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("tab", { name: "Devices" }).click();
  const remote = page.getByRole("region", { name: "Internet access" });
  await remote.getByRole("button", { name: "Connect another device" }).click();
  const image = remote.getByRole("img", {
    name: "Scan this QR code with your phone to open Chorus pairing",
  });
  await expect(image).toBeVisible();
  const first = await image.getAttribute("src");
  expect(first?.startsWith("data:image/png;base64,")).toBe(true);
  await expect(remote.getByText("AB12-CD34")).toBeVisible();
  const link = remote.getByRole("link", { name: "Open account pairing page" });
  await expect(link).toHaveAttribute("href", pair);
  await remote.getByRole("button", { name: "Create new code" }).click();
  await expect(remote.getByText("EF56-GH78")).toBeVisible();
  await expect(remote.getByText("AB12-CD34")).toHaveCount(0);
  await expect(image).toBeVisible();
  await expect.poll(() => image.getAttribute("src")).not.toBe(first);
  await expect(link).toHaveAttribute("href", pair);
  expect(requests).toEqual([{ replace: false }, { replace: true }]);
});
