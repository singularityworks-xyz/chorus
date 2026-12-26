import { expect, type Page } from "@playwright/test";

export async function openProviders(page: Page) {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  await expect(
    dialog.getByRole("tabpanel", { name: "Models & Providers" })
  ).toBeVisible();
  return dialog;
}
