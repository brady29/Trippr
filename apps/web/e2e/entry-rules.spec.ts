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
  // These tests read every stop at once: the list view, not the carousel (carousel.spec.ts covers that).
  await page.addInitScript(() => window.localStorage.setItem("trippr.stopView", "list"));
});

test("each country on the route says what a Canadian passport needs, with its source", async ({ page }) => {
  await page.goto("/trips/asia-2027/routes/route-main");
  const rules = page.getByTestId("entry-rules").first();
  await expect(rules).toContainText("Getting in · Canadian passports");

  // Main crosses five countries: South Korea, Taiwan, Hong Kong, China and Thailand.
  await expect(rules.getByTestId("entry-rule")).toHaveCount(5);
  for (const iso of ["KR", "TW", "HK", "CN", "TH"]) await expect(rules.locator(`[data-testid="entry-rule"][data-country="${iso}"]`)).toHaveCount(1);

  // South Korea: visa-free, with the days used against the 180 allowed; what you need is a tap away.
  const korea = rules.locator('[data-testid="entry-rule"][data-country="KR"]');
  await expect(korea).toHaveAttribute("data-kind", "visa-free");
  await expect(korea).toContainText("Visa-free");
  await expect(korea).toContainText("up to 180 days each");
  await expect(korea.getByTestId("visa-entry")).toHaveCount(1);
  await expect(korea.locator("details")).not.toHaveAttribute("open", "");
  await korea.getByText("What you need").click();
  await expect(korea).toContainText("e-Arrival Card");
  await expect(korea.getByRole("link", { name: "confirm on travel.gc.ca" })).toHaveAttribute("href", "https://travel.gc.ca/destinations/south-korea");
  await expect(korea).toContainText("Checked Dec 5, 2026");
  await expect(rules.locator('[data-testid="entry-rule"][data-country="TH"]')).toContainText("up to 30 days each");

  // China's visa-free policy has an end date before this trip: the warning says what is known about an extension.
  await expect(rules.locator('[data-testid="entry-rule"][data-country="CN"]')).toContainText("up to 30 days each");
  await expect(page.getByText("China visa-free policy ends before entry 1").first()).toBeVisible();
  await expect(page.getByText(/An extension to the end of 2028 was reported/).first()).toBeVisible();

  // Indonesia needs a visa on arrival: that is open without a tap. Main doesn't go there; the trip's Malaysia,
  // Singapore and Indonesia route does.
  await page.goto("/trips/asia-2027/routes/route-malaysia-indonesia");
  const indonesia = page.getByTestId("entry-rules").first().locator('[data-testid="entry-rule"][data-country="ID"]');
  await expect(indonesia).toHaveAttribute("data-kind", "visa-on-arrival");
  await expect(indonesia.locator("details")).toHaveAttribute("open", "");
  await expect(indonesia).toContainText("Visa on arrival");
  await expect(indonesia).toContainText("All Indonesia declaration");
});
