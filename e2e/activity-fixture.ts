import { expect, type Page } from "@playwright/test";
import {
  type WorkspaceMutation,
  workspaceMutationSchema,
} from "../packages/contracts/src/workspace/base/mutations";
import { E2E_REPO_DIR, OPENCODE_PORT } from "./serve-env";
import { waitForSyncLive } from "./sync-state";
import { signIn } from "./workspace-fixture";

export const activityBoard = "Board activity walkthrough";
const activityURL = `http://127.0.0.1:${OPENCODE_PORT}/fixture/activity`;

export async function expectOneExecution(
  instructions: { sessionID: string; text: string }[] = []
) {
  const response = await fetch(activityURL);
  expect(response.ok).toBe(true);
  expect(await response.json()).toEqual({
    builds: 1,
    approvals: 1,
    instructions: instructions.map(({ sessionID, text }) => ({
      sessionID,
      agent: "build",
      model: { providerID: "fixture", modelID: "scripted" },
      parts: [{ type: "text", text }],
    })),
  });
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

async function mutateWorkspace(
  page: Page,
  mutation: Pick<WorkspaceMutation, "type" | "payload">
) {
  const response = await page.request.post("/api/workspace", {
    headers: { origin: new URL(page.url()).origin },
    data: workspaceMutationSchema.parse({
      baseRevision: null,
      clientId: "playwright-activity",
      mutationId: crypto.randomUUID(),
      ...mutation,
    }),
  });
  expect(response.ok()).toBe(true);
}

export function createBoard(page: Page, title: string) {
  return mutateWorkspace(page, {
    type: "board.create",
    payload: {
      seed: {
        repo: {
          directory: E2E_REPO_DIR,
          sandboxes: [],
          worktree: E2E_REPO_DIR,
        },
        title,
      },
    },
  });
}

export async function selectBoard(
  page: Page,
  boardTitle: string,
  mobile: boolean
) {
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

export async function startPlan(page: Page, mobile: boolean) {
  await advance("enable");
  await signIn(page);
  await waitForSyncLive(page);
  await mutateWorkspace(page, {
    type: "preference.default_model.set",
    payload: { model: { providerID: "fixture", modelID: "scripted" } },
  });
  await createBoard(page, activityBoard);
  await selectBoard(page, activityBoard, mobile);
  if (mobile) {
    await page.getByRole("button", { name: "Create Task" }).tap();
  }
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
