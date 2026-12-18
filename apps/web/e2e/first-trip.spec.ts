import { expect, test, type Page } from "@playwright/test";
import { E2E_API_URL } from "../playwright.config";

const japan = { kind: "country", country: { iso: "JP", name: "Japan", cities: 20 } };

/*
 * Straight after sign-up: the welcome page's answers wait on the device (lib/signup-draft). With somewhere to go and
 * a start date ahead (or none, which is pencilled in), My trips makes the first trip from them and opens its setup
 * page, where the planner starts on its own; with too little, the new-trip form opens with them filled in. Guests who
 * answered and pressed "Plan a trip" get the same.
 */

const DRAFT_KEY = "trippr.signup-draft";

/** A start date a few months out, so the draft is never in the past. */
function isoInDays(days: number): string {
  const d = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

async function login(page: Page, name: string): Promise<string> {
  const res = await page.request.post(`${E2E_API_URL}/auth/dev-login`, { data: { name } });
  expect(res.ok()).toBeTruthy();
  return (await res.json()).token as string;
}

async function newAccount(page: Page, name: string, draft: Record<string, unknown>) {
  const token = await login(page, name);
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
    places: [japan],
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

test("a new account that left the dates empty still gets its first trip planned, with a start pencilled in", async ({ page }) => {
  await newAccount(page, `No Dates ${Date.now()}`, { home: null, places: [japan], startDate: "", latestReturn: "", travellers: 2 });
  await page.goto("/");
  await expect(page).toHaveURL(/\/trips\/[^/]+\/setup$/, { timeout: 20_000 });
  await expect(page.getByTestId("setup-result")).toBeVisible({ timeout: 30_000 });
  const tripId = /\/trips\/([^/]+)\/setup$/.exec(page.url())![1];
  const token = await page.evaluate(() => window.localStorage.getItem("trippr.token"));
  const trip = await page.request.get(`${E2E_API_URL}/trips/${tripId}`, { headers: { authorization: `Bearer ${token}` } });
  // About eight weeks out (a day either side for time zones).
  const start = ((await trip.json()) as { trip: { startDate: string } }).trip.startDate;
  expect([isoInDays(55), isoInDays(56), isoInDays(57)]).toContain(start);
});

test("a guest who answered the welcome page gets the first trip planned too, and is offered an account to keep it", async ({ page }) => {
  await page.addInitScript(
    ([key, value]) => {
      if (window.sessionStorage.getItem("e2e.draft-set")) return;
      window.sessionStorage.setItem("e2e.draft-set", "1");
      window.localStorage.setItem(key, value);
    },
    [DRAFT_KEY, JSON.stringify({ home: null, places: [japan], startDate: isoInDays(90), latestReturn: "", travellers: 2, savedAt: Date.now() })] as const,
  );
  await page.goto("/");
  await page.getByTestId("plan-a-trip").click();
  await expect(page).toHaveURL(/\/trips\/[^/]+\/setup$/, { timeout: 20_000 });
  await expect(page.getByTestId("setup-result")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("guest-banner")).toContainText("Sign up to keep your trips");
  expect(await page.evaluate((key) => window.localStorage.getItem(key), DRAFT_KEY)).toBeNull();
});

test("a new account without somewhere to go gets the trip form with its answers filled in", async ({ page }) => {
  await newAccount(page, `Form First ${Date.now()}`, { home: null, places: [], startDate: isoInDays(120), latestReturn: "", travellers: 2 });
  await page.goto("/");
  await expect(page.getByTestId("draft-banner")).toBeVisible();
  await expect(page.getByTestId("first-trip-autoplan")).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
});

test("two tabs open on My trips after sign-up make one first trip between them", async ({ browser }) => {
  const context = await browser.newContext();
  const first = await context.newPage();
  const token = await login(first, `Two Tabs ${Date.now()}`);
  const draft = JSON.stringify({ home: null, places: [japan], startDate: isoInDays(120), latestReturn: "", travellers: 2, savedAt: Date.now() });
  // Both tabs load with the answers already on the device, as after coming back from making the account.
  await context.addInitScript(([t]) => window.localStorage.setItem("trippr.token", t), [token] as const);
  await first.goto("/guide");
  await first.evaluate(([key, value]) => window.localStorage.setItem(key, value), [DRAFT_KEY, draft] as const);
  const second = await context.newPage();
  // Hold both tabs' trip list until both have asked for it: by then each has read the answers off the device, so
  // without a claim both would go on to make a trip.
  let waiting = 0;
  let release: () => void = () => undefined;
  const bothAsked = new Promise<void>((r) => (release = r));
  await context.route(`${E2E_API_URL}/trips`, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    if (++waiting === 2) release();
    await bothAsked;
    await route.continue();
  });
  await Promise.all([first.goto("/"), second.goto("/")]);
  // One tab goes on to set the trip up; give both time to finish what they started.
  await expect.poll(() => [first.url(), second.url()].filter((u) => /\/setup$/.test(u)).length, { timeout: 20_000 }).toBe(1);
  await first.waitForTimeout(1_000);
  const trips = await first.request.get(`${E2E_API_URL}/trips`, { headers: { authorization: `Bearer ${token}` } });
  expect((await trips.json()) as unknown[]).toHaveLength(1);
  await context.close();
});
