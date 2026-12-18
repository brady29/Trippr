import { expect, test, type Page } from "@playwright/test";
import { E2E_API_URL } from "../playwright.config";

/*
 * Straight after sign-up: the welcome page's answers wait on the device (lib/signup-draft). With somewhere to go and
 * a start date ahead, My trips makes the first trip from them and opens its setup page, where the planner starts on
 * its own; with too little, the new-trip form opens with them filled in.
 */

const DRAFT_KEY = "trippr.signup-draft";

/** A start date a few months out, so the draft is never in the past. */
function isoInDays(days: number): string {
  const d = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

async function newAccount(page: Page, name: string, draft: Record<string, unknown>) {
  const login = await page.request.post(`${E2E_API_URL}/auth/dev-login`, { data: { name } });
  expect(login.ok()).toBeTruthy();
  const token = (await login.json()).token as string;
  // Once per tab: later page loads must see what the app did with the draft, not a fresh copy of it.
  await page.addInitScript(
    ([t, key, value]) => {
      window.localStorage.setItem("trippr.token", t);
      if (window.sessionStorage.getItem("e2e.draft-set")) return;
      window.sessionStorage.setItem("e2e.draft-set", "1");
      window.localStorage.setItem(key, value);
    },
    [token, DRAFT_KEY, JSON.stringify({ ...draft, savedAt: Date.now() })] as const,
  );
}

test("a new account with enough answers goes straight to Gadaboo planning its first trip", async ({ page }) => {
  await newAccount(page, `First Trip ${Date.now()}`, {
    home: null,
    places: [{ kind: "country", country: { iso: "JP", name: "Japan", cities: 20 } }],
    startDate: isoInDays(120),
    latestReturn: isoInDays(134),
    travellers: 3,
  });
  await page.goto("/");
  await expect(page).toHaveURL(/\/trips\/[^/]+\/setup$/, { timeout: 20_000 });
  // The planner starts on its own and lands a plan (the built-in rules in this run).
  await expect(page.getByTestId("setup-result")).toBeVisible({ timeout: 30_000 });
  // The answers have done their job: going back to My trips doesn't make a second trip.
  expect(await page.evaluate((key) => window.localStorage.getItem(key), DRAFT_KEY)).toBeNull();
  await page.goto("/");
  await expect(page.getByTestId("first-trip-autoplan")).toHaveCount(0);
});

test("a new account without somewhere to go gets the trip form with its answers filled in", async ({ page }) => {
  await newAccount(page, `Form First ${Date.now()}`, { home: null, places: [], startDate: isoInDays(120), latestReturn: "", travellers: 2 });
  await page.goto("/");
  await expect(page.getByTestId("draft-banner")).toBeVisible();
  await expect(page.getByTestId("first-trip-autoplan")).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
});
