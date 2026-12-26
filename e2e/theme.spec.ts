import { expect, test, type Page } from "@playwright/test";

const password = "atrium-demo-12";

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill("mira.vell@atrium.local");
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/home/, { timeout: 15000 });
}

async function dismissTour(page: Page) {
  const skip = page.getByRole("button", { name: "Skip" });
  if (await skip.count()) {
    await skip.click();
    await expect(skip).toHaveCount(0);
  }
}

test("settings remembers light or dark across reload and a later visit", async ({ browser }) => {
  const first = await browser.newContext();
  const page = await first.newPage();
  await signIn(page);
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await dismissTour(page);

  if ((await page.getByRole("radio", { name: /Light/ }).getAttribute("aria-checked")) !== "true") {
    await page.getByRole("radio", { name: /Light/ }).click();
  }
  await expect
    .poll(async () => (await first.cookies()).find((cookie) => cookie.name === "atrium_theme")?.value)
    .toBe("light");

  await page.getByRole("radio", { name: /Dark/ }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.getByRole("radio", { name: /Dark/ })).toHaveAttribute("aria-checked", "true");
  await expect
    .poll(async () => (await first.cookies()).find((cookie) => cookie.name === "atrium_theme")?.value)
    .toBe("dark");

  const themeCookie = (await first.cookies()).find((cookie) => cookie.name === "atrium_theme");
  expect(themeCookie?.expires ?? 0).toBeGreaterThan(Date.now() / 1000);

  await page.reload();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.getByRole("radio", { name: /Dark/ })).toHaveAttribute("aria-checked", "true");
  const saved = await first.storageState();
  await first.close();

  const later = await browser.newContext({ storageState: saved });
  const laterPage = await later.newPage();
  await laterPage.goto("/settings");
  await expect(laterPage.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(laterPage.locator("html")).toHaveClass(/dark/);
  await expect(laterPage.getByRole("radio", { name: /Dark/ })).toHaveAttribute("aria-checked", "true");
  await later.close();

  const restored = await browser.newContext();
  const restoredPage = await restored.newPage();
  await signIn(restoredPage);
  await restoredPage.goto("/settings");
  await expect(restoredPage.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(restoredPage.locator("html")).toHaveClass(/dark/);
  await expect(restoredPage.getByRole("radio", { name: /Dark/ })).toHaveAttribute("aria-checked", "true");

  await restoredPage.getByRole("radio", { name: /Light/ }).click();
  await expect(restoredPage.locator("html")).not.toHaveClass(/dark/);
  await expect
    .poll(async () => (await restored.cookies()).find((cookie) => cookie.name === "atrium_theme")?.value)
    .toBe("light");
  await restoredPage.reload();
  await expect(restoredPage.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(restoredPage.locator("html")).not.toHaveClass(/dark/);
  await expect(restoredPage.getByRole("radio", { name: /Light/ })).toHaveAttribute("aria-checked", "true");
  await restored.close();
});
