import { expect, type Page } from "@playwright/test";
import { advance, expectOneExecution, startPlan } from "./activity-fixture";
import { test } from "./workspace-fixture";

const instruction =
  "Keep the current card layout and focus on keyboard navigation.";

async function openRedirect(page: Page, mobile: boolean) {
  await startPlan(page, mobile);
  await advance("complete");
  const finalization = page.waitForRequest(
    "**/api/boards/*/tasks/*/finalize-review"
  );
  await page.getByRole("button", { name: "Finalize & Implement" }).click();
  const redirectURL = new URL("redirect", (await finalization).url()).href;
  const permission = page.waitForRequest("**/api/tasks/*/approve");
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  const sessionID = new URL((await permission).url()).pathname
    .split("/")
    .at(-2);
  if (!sessionID) {
    throw new Error("No session in permission request");
  }
  await page.getByRole("button", { name: "Redirect", exact: true }).click();
  const send = page.getByRole("button", { name: "Send instruction" });
  const draft = page.getByRole("textbox", { name: "Redirect instruction" });
  await expect(send).toBeDisabled();
  await draft.fill(instruction);
  await expect(send).toBeEnabled();
  return { draft, redirectURL, send, sessionID };
}

async function stopAndCheckDelivery(page: Page, sessionID: string) {
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Retry", exact: true })
  ).toBeEnabled();
  await expectOneExecution([
    { sessionID, text: `Redirect instruction: ${instruction}` },
  ]);
}

test("redirects the running build once in its original session, then stops it", async ({
  page,
  isMobile,
}) => {
  const { redirectURL, send, sessionID } = await openRedirect(page, isMobile);
  const redirected = page.waitForResponse(redirectURL);
  await send.click();
  const response = await redirected;
  expect(response.request().method()).toBe("POST");
  expect(response.request().postDataJSON()).toEqual({ text: instruction });
  expect(response.ok()).toBe(true);
  expect(await response.json()).toMatchObject({
    accepted: true,
    sessionId: sessionID,
  });
  await expect(
    page.getByRole("status").filter({ hasText: "Instruction sent." })
  ).toBeVisible();
  await stopAndCheckDelivery(page, sessionID);
});

test("keeps the redirect draft without resending when a delivered instruction loses its response", async ({
  page,
  isMobile,
}) => {
  const { draft, redirectURL, send, sessionID } = await openRedirect(
    page,
    isMobile
  );
  await page.route(redirectURL, async (route) => {
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    await route.abort("connectionreset");
  });
  await send.click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Could not confirm delivery" })
  ).toBeVisible();
  await expect(draft).toHaveValue(instruction);
  await stopAndCheckDelivery(page, sessionID);
});
