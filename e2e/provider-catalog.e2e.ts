import { expect } from "@playwright/test";
import { openProviders } from "./provider-fixture";
import { signIn, test } from "./workspace-fixture";

const modelPicker = /^Choose model\./;
const selectedFixture =
  /^Choose model\. Current selection: Scripted Model, Fixture Provider/;
const customEndpoint = /^Custom endpoint/;

test("retries a failed catalog load and persists the selected model across reload", async ({
  page,
}) => {
  await signIn(page);
  await page.route("**/api/models", (route) =>
    route.fulfill({ status: 503, json: { code: "catalog_unavailable" } })
  );
  const dialog = await openProviders(page);
  const failure = dialog.getByText(
    "Could not load available models. Check the engine connection and retry."
  );
  await expect(failure).toBeVisible();
  await page.unroute("**/api/models");
  await dialog.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(failure).toHaveCount(0);
  await dialog.getByRole("button", { name: modelPicker }).click();
  await page.getByRole("button", { name: "Scripted Model" }).click();
  await expect(
    dialog.getByRole("button", { name: selectedFixture })
  ).toBeVisible();

  await page.reload();
  await openProviders(page);
  await expect(
    dialog.getByRole("button", { name: selectedFixture })
  ).toBeVisible();
});

test("validates custom model rows, preserves a rejected endpoint and clears the saved key", async ({
  page,
}) => {
  const requests: unknown[] = [];
  await page.route("**/api/opencode/configure-custom-provider", (route) => {
    requests.push(route.request().postDataJSON());
    return requests.length === 1
      ? route.fulfill({
          status: 422,
          json: { code: "custom_provider_validation_unavailable" },
        })
      : route.fulfill({
          json: { configured: true, providerIDs: ["fixture", "gateway"] },
        });
  });
  await signIn(page);
  const dialog = await openProviders(page);
  await dialog.getByRole("button", { name: customEndpoint }).click();
  await dialog.getByLabel("Provider name").fill("Test Gateway");
  await dialog.getByLabel("Provider ID").fill("gateway");
  const url = dialog.getByLabel("Base URL");
  await url.fill("https://gateway.example/v1/");
  const key = dialog.getByLabel("API key (optional)");
  await expect(key).toHaveAttribute("type", "password");
  await key.fill("fixture-secret");
  await dialog.getByLabel("Model ID").fill("fast");
  await dialog.getByLabel("Model name").fill("Fast");
  await dialog.getByRole("button", { name: "Add model" }).click();
  await dialog.getByLabel("Model 2 ID").fill("fast");
  await dialog.getByLabel("Model 2 name").fill("Precise");
  const save = dialog.getByRole("button", { name: "Configure endpoint" });
  await save.click();
  await expect(
    dialog.getByText("Each model must have a unique ID.")
  ).toBeVisible();
  expect(requests).toHaveLength(0);
  await dialog.getByLabel("Model 2 ID").fill("precise");
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Check that /models rejects invalid keys."
  );
  await expect(key).toHaveValue("fixture-secret");
  await url.fill("https://gateway.example/v2/");
  await save.click();
  await expect(
    dialog.getByText("Test Gateway is available in the model picker.")
  ).toBeVisible();
  await expect(key).toHaveValue("");
  await expect(dialog.getByLabel("Model 2 ID")).toHaveCount(0);
  expect(requests).toEqual(
    ["v1", "v2"].map((version) => ({
      apiKey: "fixture-secret",
      baseURL: `https://gateway.example/${version}`,
      models: [
        { id: "fast", name: "Fast" },
        { id: "precise", name: "Precise" },
      ],
      name: "Test Gateway",
      providerID: "gateway",
    }))
  );
});
