import { expect, test } from "@playwright/test";

/**
 * Guests (spec feature 2): "Plan a trip" with no account, set the trip up, then sign up (local sign-in here) and
 * keep it. The taste quiz (feature 6) is offered before setup; "Not now" skips it.
 */
test.describe.configure({ mode: "serial" });

test("a guest plans a trip, gets a draft, and keeps it by signing up", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("plan-a-trip").click();
  await expect(page.getByTestId("guest-banner")).toContainText("planning as a guest");

  // A guest starts with no trips, so the wizard is open.
  await page.getByLabel("Trip name").fill("Guest weekend");
  await page.getByLabel("Starts").fill("2027-04-01");
  await page.getByLabel("Home by (optional)").fill("2027-04-05");
  await page.getByRole("button", { name: "Next: Where" }).click();
  const where = page.getByRole("combobox", { name: "Places you want to go" });
  await where.fill("Tokyo");
  await expect(page.getByRole("option", { name: /Tokyo/ }).first()).toBeVisible();
  await where.press("Enter");
  await page.getByRole("button", { name: "Skip to review" }).click();
  await page.getByRole("button", { name: "Create trip and set it up" }).click();

  // The taste quiz comes first for a guest; it can wait.
  const quiz = page.getByTestId("taste-quiz");
  await expect(quiz).toBeVisible();
  await quiz.getByTestId("taste-not-now").click();

  await expect(page).toHaveURL(/\/setup$/);
  await expect(page.getByTestId("setup-result")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("setup-stops")).toContainText("Tokyo");

  // Signing up keeps the trip.
  await page.getByTestId("guest-sign-up").click();
  const sheet = page.getByTestId("sign-up-sheet");
  await expect(sheet).toBeVisible();
  await sheet.getByLabel("Your name (local sign-in)").fill("E2E Guest Claimer");
  await sheet.getByTestId("sign-up-local").click();
  await expect(page.getByTestId("guest-banner")).toHaveCount(0);

  await page.goto("/");
  await expect(page.getByTestId("next-departure").filter({ hasText: "Guest weekend" })).toBeVisible();
  await expect(page.getByTestId("next-departure").filter({ hasText: "Guest weekend" })).toContainText("owner");
});

test("a guest is asked to sign up before inviting anyone", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("plan-a-trip").click();
  await page.getByLabel("Trip name").fill("Solo guest trip");
  await page.getByLabel("Starts").fill("2027-05-01");
  await page.getByRole("button", { name: "Next: Where" }).click();
  await page.getByRole("button", { name: "Skip to review" }).click();
  await page.getByRole("checkbox", { name: /Let Gadaboo set it up/ }).uncheck();
  await page.getByRole("button", { name: "Create trip", exact: true }).click();
  await page.waitForURL(/\/trips\/[^/]+$/);

  await page.getByRole("button", { name: "Create link" }).click();
  const sheet = page.getByTestId("sign-up-sheet");
  await expect(sheet).toContainText("Sign up to keep this trip");
  await sheet.getByRole("button", { name: "Not now" }).click();
  await expect(sheet).toHaveCount(0);
});
