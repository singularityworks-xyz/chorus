import { expect, type Page } from "@playwright/test";
import { advance, expectOneExecution, startPlan } from "./activity-fixture";
import { restartWorkspace, test } from "./workspace-fixture";

function button(page: Page, name: string) {
  return page.getByRole("button", { name, exact: true });
}

async function requestPermission(page: Page) {
  await advance("complete");
  await button(page, "Finalize & Implement").click();
  await expect(button(page, "Approve")).toBeEnabled();
}

test("rejects a plan, retries it, then stops the approved build", async ({
  page,
  isMobile,
}) => {
  await startPlan(page, isMobile);
  await advance("complete");
  await button(page, "Reject").click();
  await button(page, "Retry").click();
  await button(page, "Finalize & Implement").click();
  await button(page, "Approve").click();
  await button(page, "Stop").click();
  await expect(button(page, "Stop")).toHaveCount(0);
  await expect(button(page, "Retry")).toHaveCount(2);
});

test("preserves both selections after a failed answer and retries only the intended question", async ({
  page,
  isMobile,
}) => {
  await startPlan(page, isMobile);
  await requestPermission(page);
  await button(page, "Approve").click();
  await expect(button(page, "Stop")).toBeVisible();
  await advance("question");
  await advance("question");
  const answer = button(page, "Answer");
  await expect(answer).toHaveCount(2);
  await page
    .getByRole("button", { name: "Preserve current behavior" })
    .first()
    .click();
  await page
    .getByRole("button", { name: "Apply the requested change" })
    .last()
    .click();
  const replies: { url: string; body: unknown }[] = [];
  await page.route("**/api/tasks/*/questions/*/reply", (route) => {
    const request = route.request();
    replies.push({ url: request.url(), body: request.postDataJSON() });
    return replies.length === 1
      ? route.abort("connectionreset")
      : route.continue();
  });
  await answer.first().click();
  await expect(
    page.getByText("Your answers are preserved", { exact: false })
  ).toBeVisible();
  await expect(answer).toHaveCount(2);
  await answer.first().click();
  await expect(answer).toHaveCount(1);
  await expect(
    page
      .getByText("Which behavior should request 2 keep?")
      .filter({ visible: true })
  ).toBeVisible();
  await answer.click();
  await expect(answer).toHaveCount(0);
  await expect(button(page, "Retry")).toBeEnabled();
  expect(replies).toHaveLength(3);
  expect(replies[0]).toEqual(replies[1]);
  expect(replies[1]?.url).not.toEqual(replies[2]?.url);
  expect(replies.slice(1).map(({ body }) => body)).toEqual(
    [0, 1].map((index) => ({
      answers: [{ questionIndex: 0, optionIndices: [index] }],
    }))
  );
});

test("blocks stale review actions until the board reconciles a lost approval response", async ({
  page,
  isMobile,
}) => {
  let dropEvents = false;
  let resume: (() => void) | undefined;
  let approvals = 0;
  await page.routeWebSocket(
    (url) => url.pathname === "/ws",
    (client) => {
      const server = client.connectToServer();
      server.onMessage((frame) => {
        if (!dropEvents) {
          client.send(frame);
        }
      });
      client.onMessage((frame) => {
        if (dropEvents && frame === JSON.stringify({ type: "resync" })) {
          resume = () => {
            dropEvents = false;
            server.send(frame);
          };
        } else {
          server.send(frame);
        }
      });
    }
  );
  await startPlan(page, isMobile);
  await requestPermission(page);
  await page.route("**/api/tasks/*/approve", async (route) => {
    dropEvents = true;
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    approvals++;
    await route.abort("connectionreset");
  });
  await button(page, "Approve").click();
  await expect(
    page
      .getByText("Waiting for the latest board state")
      .filter({ visible: true })
  ).toBeVisible();
  await expect(button(page, "Approve")).toBeDisabled();
  await expect(button(page, "Reject")).toBeDisabled();
  await expect.poll(() => Boolean(resume)).toBe(true);
  resume?.();
  await expect(button(page, "Stop")).toBeVisible();
  await expect(button(page, "Approve")).toHaveCount(0);
  await advance("complete");
  await expect(button(page, "Retry")).toBeEnabled();
  expect(approvals).toBe(1);
  await expectOneExecution();
});

test("retains an unanswered permission across a Serve restart", async ({
  page,
  isMobile,
}) => {
  await startPlan(page, isMobile);
  await requestPermission(page);
  await restartWorkspace(page);
  await expect(button(page, "Approve")).toBeEnabled();
  await expect(button(page, "Reject")).toBeEnabled();
  await button(page, "Approve").click();
  await expect(button(page, "Stop")).toBeEnabled();
  await advance("complete");
  await expect(button(page, "Retry")).toBeEnabled();
  await expectOneExecution();
});
