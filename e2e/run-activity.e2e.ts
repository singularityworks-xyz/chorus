import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { E2E_REPO_DIR, OPENCODE_PORT } from "./serve-env";
import { waitForSyncLive } from "./sync-state";
import { signIn, test } from "./workspace-fixture";

const boardTitle = "Board activity walkthrough";
const taskTitle = "Improve the board activity panel";
const finalToolOutput = "Line 28: exported board configuration";
const command = "  git status --short\ngit diff --stat\n";
const firstTurnLabel = /^Turn 1/;
const reasoningLabel = /^Reasoning transcript/;
const commandLabel = /^Inspect worktree/;
const readLabel = /^Read board source/;
const childLabel = /^Inspect the board fixture/;
const responseLabel = /^Response/;
const thinkingLabel =
  /Thinking|Triangulating|Connecting the dots|Working through it/;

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
    await page.getByRole("button", { name: "Create Task" }).tap();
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
  await expect(showActivity).toContainText(thinkingLabel);
  await showActivity.scrollIntoViewIfNeeded();
  await capture(page, testInfo.project.name, "working-thinking");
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
  const turn = log.getByRole("button", { name: firstTurnLabel });
  await expect(turn).toHaveAttribute("aria-expanded", "false");
  await turn.click();
  const reasoning = log.getByRole("button", { name: reasoningLabel });
  const commandRow = log.getByRole("button", { name: commandLabel });
  const read = log.getByRole("button", { name: readLabel });
  await expect(reasoning).toHaveAttribute("aria-expanded", "false");
  await expect(commandRow).toHaveAttribute("aria-expanded", "false");
  await expect(log).not.toContainText("checking the task scope");
  await reasoning.click();
  await expect(log).toContainText("checking the task scope");
  await read.click();
  await expect(log).toContainText("src/board.ts");
  const jump = page.getByRole("button", { name: "Jump to latest" });
  await log.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(jump).toHaveCount(0);
  await advance("delta");
  await expect(log).toContainText("Live reasoning update received.");
  await expect(log).not.toContainText(finalToolOutput);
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
  if (mobile) {
    await log.evaluate((element) =>
      element.scrollIntoView({ block: "center" })
    );
  }
  await capture(page, testInfo.project.name, "working-expanded");
  await log.evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect(jump).toBeVisible();
  await commandRow.click();
  const commandText = log
    .locator("code")
    .filter({ hasText: "git status --short" });
  expect(await commandText.textContent()).toBe(command);
  await expect(log).toContainText("Exit code");
  if (!mobile) {
    await page
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"]);
    await log.getByRole("button", { name: "Copy command" }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      command
    );
  }
  await commandText.scrollIntoViewIfNeeded();
  await capture(page, testInfo.project.name, "exact-command");
  const child = log.getByRole("button", { name: childLabel });
  await expect(child).toHaveAttribute("aria-expanded", "false");
  await child.click();
  const childId = await child.getAttribute("aria-controls");
  const childLog = log.locator(`[id="${childId}"]`);
  await childLog.getByRole("button", { name: firstTurnLabel }).click();
  await childLog.getByRole("button", { name: responseLabel }).click();
  await expect(childLog).toContainText(
    "The child session found the board fixture."
  );
  await childLog
    .getByText("The child session found the board fixture.")
    .scrollIntoViewIfNeeded();
  await capture(page, testInfo.project.name, "nested-subagent");
  await child.click();
  await log.evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect(jump).toBeVisible();
  await advance("response");
  const response = log.getByRole("button", { name: responseLabel });
  await expect(response).toHaveAttribute("aria-expanded", "false");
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
  const implement = page.getByRole("button", { name: "Finalize & Implement" });
  if (mobile) {
    await implement.evaluate((element) =>
      element.scrollIntoView({ block: "center" })
    );
  }
  await capture(page, testInfo.project.name, "review");
  const editPlan = plan.getByRole("button", { name: "Edit plan" });
  if (!mobile) {
    await editPlan.focus();
    await editPlan.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Implementation Plan" });
    await expect(dialog).toBeVisible();
    await expect
      .poll(() =>
        dialog.evaluate((element) => element.contains(document.activeElement))
      )
      .toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(editPlan).toBeFocused();
  }
  await showActivity.click();
  await expect(log).toBeVisible();
  await expect(log).not.toContainText(finalToolOutput);

  await implement.click();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Stop", exact: true })
  ).toBeVisible();
  await advance("complete");
  const result = page.getByRole("region", { name: "Result" });
  await expect(
    result.getByRole("heading", { name: "Build complete" })
  ).toBeVisible();
  await expect(result.getByText("live log", { exact: true })).toBeVisible();
  await expect(result).not.toContainText("Implementation plan");
  await expect(log).toHaveCount(0);
  await expect(showActivity).toHaveAttribute("aria-expanded", "false");
  await showActivity.scrollIntoViewIfNeeded();
  if (mobile) {
    const lanes = page.getByTestId("mobile-lanes");
    await lanes.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect
      .poll(() =>
        showActivity.evaluate((element) => {
          const clearance = Number.parseFloat(
            getComputedStyle(document.documentElement).getPropertyValue(
              "--chorus-composer-clearance"
            )
          );
          return element.getBoundingClientRect().bottom + clearance;
        })
      )
      .toBeLessThanOrEqual((page.viewportSize()?.height ?? 0) + 1);
  }
  await capture(page, testInfo.project.name, "done");
});
