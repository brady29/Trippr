import { expect, test, type Page } from "@playwright/test";
import { E2E_API_URL, E2E_OWNER_INVITE } from "../playwright.config";

/**
 * Quality checks across the planning pages: every control has a name, the
 * pages fit a phone without sideways scrolling, dialogs keep focus, saves
 * survive a dropped connection, and a nights change is quick.
 */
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

const PAGES = [
  ["route editor", "/trips/asia-2027/routes/route-main", '[data-testid="stop-card"]'],
  ["swipe", "/trips/asia-2027/swipe", '[data-testid="swipe-deck"]'],
  ["compare", "/trips/asia-2027/compare?a=route-main&b=route-with-shanghai", '[data-testid="compare-budget"]'],
  ["booked", "/trips/asia-2027/bookings", '[data-testid="to-book-link"]'],
  ["to book", "/trips/asia-2027/to-book", '[data-testid="booking-progress"]'],
  ["today", "/trips/asia-2027/today", '[data-testid="today-tonight"]'],
  ["expenses", "/trips/asia-2027/expenses", '[data-testid="balances-section"]'],
  ["to-dos", "/trips/asia-2027/todos", '[aria-label="The list"]'],
  ["my trips", "/", '[data-testid="next-departure"]'],
] as const;

/** Buttons, links and form fields with no accessible name, by a simple version of the browser's rules. */
async function unnamed(page: Page) {
  return page.evaluate(() => {
    const named = (el: Element) => {
      const h = el as HTMLElement;
      if (h.getAttribute("aria-hidden") === "true" || h.closest("[aria-hidden=true]")) return true;
      if (h.getAttribute("aria-label")?.trim()) return true;
      const by = h.getAttribute("aria-labelledby");
      if (by && by.split(/\s+/).some((id) => document.getElementById(id)?.textContent?.trim())) return true;
      if (h.textContent?.trim()) return true;
      if (h.getAttribute("title")?.trim()) return true;
      if ((h as HTMLInputElement).labels?.length) return true;
      if (h.getAttribute("placeholder")?.trim()) return true;
      if (h.querySelector("img[alt]:not([alt=''])")) return true;
      return false;
    };
    const visible = (el: Element) => (el as HTMLElement).offsetParent !== null;
    return [...document.querySelectorAll("button, a[href], input:not([type=hidden]), select, textarea")]
      .filter((el) => visible(el) && !named(el))
      .map((el) => el.outerHTML.slice(0, 120));
  });
}

for (const [name, url, ready] of PAGES) {
  test(`every control on ${name} has a name`, async ({ page }) => {
    await page.goto(url);
    await expect(page.locator(ready).first()).toBeVisible();
    expect(await unnamed(page)).toEqual([]);
  });

  test(`${name} fits a phone without sideways scrolling @phone`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(url);
    await expect(page.locator(ready).first()).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });
}

test("the stop dialog keeps focus inside and gives it back", async ({ page }) => {
  await page.goto("/trips/asia-2027/routes/route-main");
  const opener = page.locator('[data-testid="stop-card"][data-city="SEL"]').getByRole("button", { name: "Where to stay" });
  await opener.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  for (let i = 0; i < 40; i++) await page.keyboard.press("Tab");
  expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test("a change made while offline waits, then saves when the connection is back", async ({ page, context }) => {
  await page.goto("/trips/asia-2027/routes/route-main");
  const chiangMai = page.locator('[data-testid="stop-card"][data-city="CNX"]');
  const before = Number((await chiangMai.getByTestId("stop-nights").innerText()).split(" ")[0]);
  await context.setOffline(true);
  await chiangMai.getByRole("button", { name: "One more night in Chiang Mai" }).click();
  await expect(page.getByTestId("offline-banner")).toContainText("You're offline");
  await expect(page.getByTestId("change-bar")).toContainText("I'll save your changes, in order, when you're back online");
  await context.setOffline(false);
  await expect(page.getByTestId("offline-banner")).toHaveCount(0, { timeout: 20_000 });
  await page.reload();
  await expect(page.locator('[data-testid="stop-card"][data-city="CNX"]').getByTestId("stop-nights")).toHaveText(`${before + 1} nights`);
  // Put it back.
  await page.locator('[data-testid="stop-card"][data-city="CNX"]').getByRole("button", { name: "One fewer night in Chiang Mai" }).click();
  await expect(page.getByTestId("change-bar")).toBeVisible();
});

/** Time from pressing "one more night" to the new number on screen, on the given route. */
async function nightsChangeMs(page: Page, url: string, city: string, cityName: string) {
  await page.goto(url);
  const card = page.locator(`[data-testid="stop-card"][data-city="${city}"]`);
  await expect(card.getByTestId("stop-nights")).toBeVisible();
  // Let the page settle (fonts, the line map's first animation) before timing.
  await page.waitForTimeout(800);
  return page.evaluate(
    async ({ city, cityName }) => {
      const el = document.querySelector(`[data-testid="stop-card"][data-city="${city}"] [data-testid="stop-nights"]`)!;
      const btn = document.querySelector<HTMLButtonElement>(`[data-testid="stop-card"][data-city="${city}"] button[aria-label="One more night in ${cityName}"]`)!;
      const before = el.textContent;
      const t0 = performance.now();
      const done = new Promise<number>((resolve) => {
        const mo = new MutationObserver(() => {
          if (el.textContent !== before) {
            mo.disconnect();
            resolve(performance.now() - t0);
          }
        });
        mo.observe(el, { characterData: true, childList: true, subtree: true });
      });
      btn.click();
      return done;
    },
    { city, cityName },
  );
}

/** The production build (CI) is held to the spec's 100 ms (it measures about 20 ms); the dev server is several times slower. */
const NIGHTS_BUDGET_MS = process.env.CI ? 100 : 400;

test("a nights change shows on screen quickly", async ({ page }) => {
  const ms = await nightsChangeMs(page, "/trips/asia-2027/routes/route-main", "CNX", "Chiang Mai");
  console.log(`nights change on screen in ${Math.round(ms)} ms (11 stops)`);
  expect(ms).toBeLessThan(NIGHTS_BUDGET_MS);
  const card = page.locator('[data-testid="stop-card"][data-city="CNX"]');
  await card.getByRole("button", { name: "One fewer night in Chiang Mai" }).click();
  await expect(page.getByTestId("change-bar")).toBeVisible();
});

test("a nights change on a 20-stop route is quick too", async ({ page, request }) => {
  const headers = { authorization: `Bearer ${token}` };
  const trip = await (await request.post(`${E2E_API_URL}/trips`, { headers, data: { name: "Twenty stops", startDate: "2027-03-01", travellers: 4 } })).json();
  const codes = ["TYO", "OSA", "HIJ", "FUK", "SEL", "PUS", "BJS", "SIA", "CKG", "CTU", "CAN", "HKG", "TPE", "HAN", "DAD", "SGN", "BKK", "CNX", "KUL", "SIN"];
  let view = await (await request.get(`${E2E_API_URL}/routes/${trip.routeId}`, { headers })).json();
  for (const cityCode of codes) {
    const res = await request.post(`${E2E_API_URL}/routes/${trip.routeId}/stops`, { headers, data: { cityCode, nights: 2, version: view.route.version } });
    expect(res.ok(), await res.text()).toBeTruthy();
    view = await res.json();
  }
  expect(view.stops.length).toBeGreaterThanOrEqual(20);
  const ms = await nightsChangeMs(page, `/trips/${trip.id}/routes/${trip.routeId}`, "HKG", "Hong Kong");
  console.log(`nights change on screen in ${Math.round(ms)} ms (${view.stops.length} stops)`);
  expect(ms).toBeLessThan(NIGHTS_BUDGET_MS);
});
