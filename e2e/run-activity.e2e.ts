import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { E2E_REPO_DIR, OPENCODE_PORT } from "./serve-env";
import { waitForSyncLive } from "./sync-state";
import { signIn, test } from "./workspace-fixture";

const boardTitle = "Board activity walkthrough";
const taskTitle = "Improve the board activity panel";
const finalToolOutput = "Line 28: exported board configuration";

async function advance(
  action: "enable" | "tool" | "delta" | "response" | "complete"
) {
  const response = await fetch(
    `http://127.0.0.1:${OPENCODE_PORT}/fixture/activity`,
    {
      body: JSON.stringify(action),
      headers: { "content-type": "application/json" },
      method: "POST",
    }
  );
  expect(response.ok, `Fixture ${action} returned ${response.status}`).toBe(
    true
  );
}

async function createBoard(page: Page) {
  const origin = new URL(page.url()).origin;
  for (const mutation of [
    {
      type: "preference.default_model.set",
      payload: { model: { providerID: "fixture", modelID: "scripted" } },
    },
    {
      type: "board.create",
      payload: {
        seed: {
          repo: {
            directory: E2E_REPO_DIR,
            sandboxes: [],
            worktree: E2E_REPO_DIR,
          },
          title: boardTitle,
        },
      },
    },
  ]) {
    const response = await page.request.post("/api/workspace", {
      headers: { origin },
      data: {
        baseRevision: null,
        clientId: "playwright-activity",
        mutationId: crypto.randomUUID(),
        ...mutation,
      },
    });
    expect(response.ok()).toBe(true);
  }
}

async function selectBoard(page: Page, mobile: boolean) {
  if (mobile) {
    const chip = page.locator(`button[data-board-title="${boardTitle}"]`);
    if (await chip.count()) {
      await chip.click();
    }
    await expect(page.getByRole("heading", { name: boardTitle })).toBeVisible();
  } else {
    await page.getByRole("combobox").click();
    await page.getByRole("option", { name: boardTitle }).click();
    await page.getByRole("button", { name: "Fit view" }).click();
  }
}

async function capture(page: Page, project: string, state: string) {
  const directory = process.env.CHORUS_ACTIVITY_CAPTURES;
  if (directory) {
    await page.screenshot({ path: join(directory, `${project}-${state}.png`) });
  }
}

test("streams an expandable activity log and keeps the Review plan visible", async ({
  page,
}, testInfo) => {
  await advance("enable");
  await signIn(page);
  await waitForSyncLive(page);
  await createBoard(page);
  const mobile = testInfo.project.name === "mobile";
  await selectBoard(page, mobile);
  await page.getByRole("button", { name: "Auto review mode" }).click();
  await expect(
    page.getByRole("button", { name: "Manual review mode" })
  ).toBeEnabled();
  const composer = page.getByRole("textbox", { name: "Prompt Chorus" });
  await composer.fill(taskTitle);
  await composer.press("Enter");

  const showActivity = page.getByRole("button", { name: "Show run activity" });
  const log = page.getByRole("region", { name: "Run activity log" });
  await expect(showActivity).toHaveAttribute("aria-expanded", "false");
  await expect(log).toHaveCount(0);
  await advance("tool");
  await expect(showActivity).toContainText("Reading a file");
  await showActivity.scrollIntoViewIfNeeded();
  await capture(page, testInfo.project.name, "working-collapsed");
  if (mobile) {
    await showActivity.tap();
  } else {
    await showActivity.focus();
    await showActivity.press("Enter");
  }
  await expect(log).toContainText("src/board.ts");
  await expect(log).toContainText("Read board source");
  await expect(log).toContainText("checking the task scope");
  await advance("delta");
  await expect(log).toContainText("Live reasoning update received.");
  await expect(log).toContainText(finalToolOutput);
  await expect
    .poll(() =>
      log.evaluate((element) =>
        Math.abs(
          element.scrollHeight - element.clientHeight - element.scrollTop
        )
      )
    )
    .toBeLessThan(3);
  await log.scrollIntoViewIfNeeded();
  await capture(page, testInfo.project.name, "working-expanded");
  await log.evaluate((element) => {
    element.scrollTop = 0;
  });
  const jump = page.getByRole("button", { name: "Jump to latest" });
  await expect(jump).toBeVisible();
  await advance("response");
  await expect(log).toContainText("Preparing the implementation plan.");
  await expect.poll(() => log.evaluate((element) => element.scrollTop)).toBe(0);
  await jump.click();
  await expect(jump).toHaveCount(0);

  await advance("complete");
  const plan = page.getByRole("region", { name: "Plan" });
  await expect(
    plan.getByRole("heading", { name: "Implementation plan" })
  ).toBeVisible();
  await expect(plan.getByText("live output", { exact: true })).toBeVisible();
  await expect(plan).not.toContainText("Live reasoning update received.");
  await expect(log).toHaveCount(0);
  await expect(showActivity).toHaveAttribute("aria-expanded", "false");
  await showActivity.scrollIntoViewIfNeeded();
  await capture(page, testInfo.project.name, "review");
  await showActivity.click();
  await expect(log).toContainText(finalToolOutput);
});
