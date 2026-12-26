import { expect, type Page } from "@playwright/test";
import { E2E_REPO_DIR, OPENCODE_PORT } from "./serve-env";
import { waitForSyncLive } from "./sync-state";
import { signIn } from "./workspace-fixture";

const activityURL = `http://127.0.0.1:${OPENCODE_PORT}/fixture/activity`;

export async function expectOneExecution() {
  const response = await fetch(activityURL);
  expect(response.ok).toBe(true);
  expect(await response.json()).toEqual({ builds: 1, approvals: 1 });
}

export async function advance(
  action: "enable" | "tool" | "delta" | "response" | "complete" | "question"
) {
  const response = await fetch(activityURL, {
    body: JSON.stringify(action),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  expect(response.ok, `Fixture ${action} returned ${response.status}`).toBe(
    true
  );
}

async function createBoard(page: Page, boardTitle: string) {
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

async function selectBoard(page: Page, boardTitle: string, mobile: boolean) {
  if (mobile) {
    const chip = page.locator(`button[data-board-title="${boardTitle}"]`);
    if (await chip.count()) {
      await chip.click();
    }
    await expect(page.getByRole("heading", { name: boardTitle })).toBeVisible();
    await page.getByRole("button", { name: "Create Task" }).tap();
  } else {
    await page.getByRole("combobox").click();
    await page.getByRole("option", { name: boardTitle }).click();
    await page.getByRole("button", { name: "Fit view" }).click();
  }
}

export async function startPlan(page: Page, mobile: boolean) {
  const boardTitle = "Board activity walkthrough";
  await advance("enable");
  await signIn(page);
  await waitForSyncLive(page);
  await createBoard(page, boardTitle);
  await selectBoard(page, boardTitle, mobile);
  await page.getByRole("button", { name: "Auto review mode" }).click();
  await expect(
    page.getByRole("button", { name: "Manual review mode" })
  ).toBeEnabled();
  const composer = page.getByRole("textbox", { name: "Prompt Chorus" });
  await composer.fill("Improve the board activity panel");
  await composer.press("Enter");

  await expect(
    page.getByRole("button", { name: "Show run activity" })
  ).toBeVisible();
}
