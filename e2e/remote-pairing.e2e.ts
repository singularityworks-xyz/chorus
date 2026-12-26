import { expect, test } from "@playwright/test";
import { PAIRING_RETURN_TARGET_KEY } from "../packages/contracts/src/hosting/ingress";
import {
  account,
  claim,
  continuation,
  host,
  pair,
  qr,
  secret,
  setupPortal,
} from "./remote-pairing-fixture";

test.describe("remote pairing", { tag: "@pairing" }, () => {
  test("QR sign-in resumes after reload and sends secrets only in the intended POST bodies", async ({
    page,
  }) => {
    const state = await setupPortal(page);
    state.signedIn = false;
    await page.goto(qr);
    await expect(page).toHaveURL(`${pair}/sign-in`);
    await expect(
      page.getByRole("button", { name: "Continue with GitHub" })
    ).toBeEnabled();
    expect(state.entries).toEqual([{ method: "qr", secret }]);
    expect(
      await page.evaluate(() => JSON.stringify(sessionStorage))
    ).not.toContain(secret);
    await page.getByRole("button", { name: "Continue with GitHub" }).click();
    await expect(page).toHaveURL(pair);
    expect(state.signIns).toEqual([
      {
        provider: "github",
        callbackURL: pair,
        errorCallbackURL: `${pair}/sign-in`,
      },
    ]);
    const open = page.getByRole("link", { name: "Connect and open Chorus" });
    await expect(open).toHaveAttribute("href", claim.handoffUrl);
    await expect(page).toHaveURL(pair);
    await expect(page.getByText(claim.label, { exact: true })).toBeVisible();
    await page.reload();
    await expect(open).toBeVisible();
    expect(state.entries).toHaveLength(1);
    expect(state.claims).toEqual([{ continuation }, { continuation }]);
    expect(state.redeems).toEqual([]);
    state.redeemStatus = 409;
    await open.click();
    await expect(page.getByRole("status")).toContainText("10-device limit");
    await expect(page).toHaveURL(`${host}/auth/pairing`);
    state.redeemStatus = 200;
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page).toHaveURL(`${host}/`);
    const handoff = { intentId: claim.intentId, handoff: claim.handoff };
    expect(state.redeems).toEqual([handoff, handoff]);
    expect(state.hostReferrer).toBeNull();
    for (const value of [secret, claim.handoff, continuation]) {
      expect(state.urls.join(" ")).not.toContain(value);
    }
  });

  test("incomplete QR permits manual code entry and a rate-limited claim retries without reusing the code", async ({
    page,
  }) => {
    const state = await setupPortal(page);
    state.claimStatus = 429;
    await page.goto(`${pair}#incomplete`);
    const status = page.getByRole("status");
    await expect(status).toContainText("QR link is incomplete");
    await expect(page).toHaveURL(pair);
    const input = page.getByLabel("One-time code");
    const submit = page.getByRole("button", { name: "Continue", exact: true });
    await input.fill("123");
    await submit.click();
    await expect(status).toContainText("eight-character code");
    expect(state.entries).toEqual([]);
    await input.fill("ab12 cd34");
    await submit.click();
    await expect(status).toContainText("Try again in 17 seconds");
    state.claimStatus = 200;
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(
      page.getByRole("link", { name: "Connect and open Chorus" })
    ).toBeVisible();
    expect(state.entries).toEqual([{ method: "manual", code: "AB12-CD34" }]);
    await page.getByRole("link", { name: "Use a different code" }).click();
    await expect(input).toBeVisible();
    await page.reload();
    await expect(input).toHaveValue("");
    expect(state.claims).toHaveLength(2);
  });

  test("invalid and expired handoffs keep the browser on the account origin", async ({
    page,
  }) => {
    const state = await setupPortal(page);
    state.result = {
      ...claim,
      handoffUrl: claim.handoffUrl.replace("#", "?redirect=1#"),
    };
    await page.goto(qr);
    const status = page.getByRole("status");
    await expect(status).toContainText("invalid connection address");
    const open = page.getByRole("link", { name: "Connect and open Chorus" });
    await expect(open).toHaveCount(0);
    state.result = { ...claim, expiresAt: Date.now() - 1000 };
    await page.getByRole("button", { name: "Try again" }).click();
    await open.click();
    await expect(status).toContainText("connection expired");
    await expect(page).toHaveURL(pair);
    expect(state.urls.some((url) => url.startsWith(host))).toBe(false);
  });

  test("account disconnect requires confirmation and disappears from the directory after refresh", async ({
    page,
  }) => {
    const state = await setupPortal(page);
    await page.goto(account);
    const remove = page.getByRole("button", { name: "Disconnect host" });
    await remove.click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).not.toBeVisible();
    expect(state.revocations).toEqual([]);
    await remove.click();
    await dialog
      .getByRole("button", { name: "Disconnect", exact: true })
      .click();
    await expect(page.getByRole("status")).toContainText("Host disconnected");
    await page.reload();
    await expect(
      page.getByText("Enable internet access in Chorus", { exact: false })
    ).toBeVisible();
    expect(state.revocations).toEqual([claim.hostId]);
  });

  for (const [label, saved, expected] of [
    [
      "a saved board and card",
      "/?board=one&card=two&other=ignored#ignored",
      "/?board=one&card=two",
    ],
    [
      "an unrelated origin",
      "https://other.example.net/?board=one&card=two",
      "/",
    ],
  ]) {
    test(`handoff consumes the saved return address once for ${label}`, async ({
      page,
    }) => {
      await setupPortal(page);
      await page.goto(host);
      await page.evaluate(
        ({ key, target }) => sessionStorage.setItem(key, target),
        { key: PAIRING_RETURN_TARGET_KEY, target: saved }
      );
      await page.goto(claim.handoffUrl);
      await expect(page).toHaveURL(host + expected);
      expect(
        await page.evaluate(
          (key) => sessionStorage.getItem(key),
          PAIRING_RETURN_TARGET_KEY
        )
      ).toBeNull();
    });
  }

  test("a removed handoff cannot be replayed by reloading the host page", async ({
    page,
  }) => {
    const state = await setupPortal(page);
    state.redeemStatus = 404;
    await page.goto(claim.handoffUrl);
    const status = page.getByRole("status");
    await expect(status).toContainText("no longer available");
    await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(
      0
    );
    await page.reload();
    await expect(status).toContainText("link is incomplete");
    expect(state.redeems).toEqual([
      { handoff: claim.handoff, intentId: claim.intentId },
    ]);
    await expect(
      page.getByRole("link", { name: "Return to account pairing" })
    ).toHaveAttribute("href", pair);
  });
});
