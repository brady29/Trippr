import type { RouteView } from "@trippr/contracts";
import { expect, test } from "@playwright/test";
import { E2E_API_URL, E2E_OWNER_INVITE } from "../playwright.config";

/** Today: one day of the current route as the group lives it, browsable day by day. */
let token = "";
let view: RouteView;

test.beforeAll(async ({ request }) => {
  const login = await request.post(`${E2E_API_URL}/auth/dev-login`, { data: { name: "E2E Owner" } });
  token = (await login.json()).token;
  const headers = { authorization: `Bearer ${token}` };
  const accept = await request.post(`${E2E_API_URL}/invites/${E2E_OWNER_INVITE}/accept`, { headers });
  expect([200, 404]).toContain(accept.status());
  view = await (await request.get(`${E2E_API_URL}/routes/route-main`, { headers })).json();
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript((t) => window.localStorage.setItem("trippr.token", t), token);
});

test("before the trip it shows day 1 with a countdown, and steps through the days", async ({ page }) => {
  await page.goto("/trips/asia-2027/today");
  await expect(page.getByTestId("today-phase")).toContainText("The trip starts in");
  await expect(page.getByTestId("today-tonight")).toBeVisible();
  await page.getByRole("button", { name: "The day after" }).click();
  await expect(page).toHaveURL(/today\?date=\d{4}-\d{2}-\d{2}/);
  await page.getByRole("button", { name: "Today" }).click();
  await expect(page).not.toHaveURL(/date=/);
});

test("a day in the first city shows where you sleep and what's planned", async ({ page }) => {
  const first = view.stops[0]!;
  await page.goto(`/trips/asia-2027/today?date=${first.arrive}`);
  await expect(page.getByTestId("today-tonight")).toContainText(`Tonight in ${first.city.name}`);
  await expect(page.getByTestId("today-tonight")).toContainText(`Night 1 of ${first.nights}`);
  await expect(page.getByTestId("today-plans")).toBeVisible();
  // The menu has the page.
  await expect(page.getByRole("link", { name: "Today" }).first()).toBeVisible();
});
