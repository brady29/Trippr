import { expect, test } from "@playwright/test";
import { E2E_API_URL, E2E_OWNER_INVITE } from "../playwright.config";

/** The checks panel says what each country on the route needs to get in on a Canadian passport. Read-only. */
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

test("each country on the route says what a Canadian passport needs, with its source", async ({ page }) => {
  await page.goto("/trips/asia-2027/routes/route-main");
  const rules = page.getByTestId("entry-rules").first();
  await expect(rules).toContainText("Getting in · Canadian passports");

  // Japan: visa-free, with the days used against the 90 allowed; what you need is a tap away.
  const japan = rules.locator('[data-testid="entry-rule"][data-country="JP"]');
  await expect(japan).toHaveAttribute("data-kind", "visa-free");
  await expect(japan).toContainText("Visa-free");
  await expect(japan).toContainText("up to 90 days each");
  await expect(japan.getByTestId("visa-entry")).toHaveCount(1);
  await expect(japan.locator("details")).not.toHaveAttribute("open", "");
  await japan.getByText("What you need").click();
  await expect(japan).toContainText("Visit Japan Web");
  await expect(japan.getByRole("link", { name: "confirm on travel.gc.ca" })).toHaveAttribute("href", "https://travel.gc.ca/destinations/japan");
  await expect(japan).toContainText("Checked Dec 5, 2026");

  // Indonesia needs a visa on arrival: that is open without a tap.
  const indonesia = rules.locator('[data-testid="entry-rule"][data-country="ID"]');
  await expect(indonesia).toHaveAttribute("data-kind", "visa-on-arrival");
  await expect(indonesia.locator("details")).toHaveAttribute("open", "");
  await expect(indonesia).toContainText("Visa on arrival");
  await expect(indonesia).toContainText("All Indonesia declaration");

  // China's visa-free policy has an end date before this trip: the warning says what is known about an extension.
  await expect(rules.locator('[data-testid="entry-rule"][data-country="CN"]')).toContainText("up to 30 days each");
  await expect(page.getByText("China visa-free policy ends before entry 1").first()).toBeVisible();
  await expect(page.getByText(/An extension to the end of 2028 was reported/).first()).toBeVisible();
});
