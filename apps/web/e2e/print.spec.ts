import { expect, test } from "@playwright/test";
import { E2E_API_URL, E2E_OWNER_INVITE } from "../playwright.config";

/** The trip on paper: every day with its tickets, hotel and plans, without the app around it when printed. */
let token = "";

test.beforeAll(async ({ request }) => {
  const login = await request.post(`${E2E_API_URL}/auth/dev-login`, { data: { name: "E2E Owner" } });
  token = (await login.json()).token;
  const accept = await request.post(`${E2E_API_URL}/invites/${E2E_OWNER_INVITE}/accept`, { headers: { authorization: `Bearer ${token}` } });
  expect([200, 404]).toContain(accept.status());
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript((t) => window.localStorage.setItem("trippr.token", t), token);
});

test("lists every day of the trip, and prints without the menu", async ({ page }) => {
  await page.goto("/trips/asia-2027/itinerary");
  await page.getByRole("link", { name: "Print" }).click();
  await expect(page).toHaveURL(/\/print$/);
  const pack = page.getByTestId("trip-pack");
  await expect(pack).toContainText("Sample trip: East Asia");
  expect(await page.getByTestId("pack-day").count()).toBeGreaterThan(30);
  await expect(pack).toContainText("Sleep:");
  await page.emulateMedia({ media: "print" });
  await expect(page.getByTestId("sidebar")).toBeHidden();
  await expect(page.getByTestId("print-button")).toBeHidden();
});
