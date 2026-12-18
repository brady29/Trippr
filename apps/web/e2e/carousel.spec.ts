import type { RouteView } from "@gadaboo/contracts";
import { expect, test, type Page } from "@playwright/test";
import { E2E_API_URL, E2E_OWNER_INVITE } from "../playwright.config";

/**
 * The route's stops as a carousel: one city in front, the others turned in at the sides, the last leading round to
 * the first. On a copy of Main so nothing here changes the route other specs read.
 */
test.describe.configure({ mode: "serial" });

let token = "";
let routeId = "";
let codes: string[] = [];

test.beforeAll(async ({ request }) => {
  const headers = () => ({ authorization: `Bearer ${token}` });
  token = (await (await request.post(`${E2E_API_URL}/auth/dev-login`, { data: { name: "E2E Owner" } })).json()).token;
  await request.post(`${E2E_API_URL}/invites/${E2E_OWNER_INVITE}/accept`, { headers: headers() });
  const res = await request.post(`${E2E_API_URL}/trips/asia-2027/routes`, { headers: headers(), data: { fromRouteId: "route-main", name: "Carousel e2e" } });
  expect(res.ok()).toBeTruthy();
  const view = (await res.json()) as RouteView;
  routeId = view.route.id;
  codes = view.stops.map((s) => s.city.code);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript((t) => window.localStorage.setItem("trippr.token", t), token);
});

const front = (page: Page) => page.getByTestId("stop-carousel").locator('[data-offset="0"] [data-testid="stop-card"]');

test("turns stop by stop and loops from the last stop back to the first", async ({ page }) => {
  await page.goto(`/trips/asia-2027/routes/${routeId}`);
  await expect(front(page)).toHaveAttribute("data-city", codes[0]!);
  await page.getByTestId("carousel-next").click();
  await expect(front(page)).toHaveAttribute("data-city", codes[1]!);
  // Back past the first stop comes round to the last.
  await page.getByTestId("carousel-prev").click();
  await page.getByTestId("carousel-prev").click();
  await expect(front(page)).toHaveAttribute("data-city", codes.at(-1)!);
  // The arrow keys turn it too, and the last stop leads on to the first.
  await page.keyboard.press("ArrowRight");
  await expect(front(page)).toHaveAttribute("data-city", codes[0]!);
  // A card at the side comes to the front when clicked.
  const right = page.getByTestId("stop-carousel").locator('[data-offset="1"]');
  await right.getByRole("button", { name: /^Show / }).click();
  await expect(front(page)).toHaveAttribute("data-city", codes[1]!);
});

test("only the card in front can be used, and the list view is a click away and remembered", async ({ page }) => {
  await page.goto(`/trips/asia-2027/routes/${routeId}`);
  await expect(front(page).getByRole("button", { name: /^One more night in / })).toBeEnabled();
  await expect(page.getByTestId("stop-carousel").locator('[data-offset="1"] [inert]')).toHaveCount(1);
  await page.getByTestId("stop-view-toggle").click();
  await expect(page.getByTestId("stop-carousel")).toHaveCount(0);
  await expect(page.getByTestId("stop-card")).toHaveCount(codes.length);
  await page.reload();
  await expect(page.getByTestId("stop-carousel")).toHaveCount(0);
  await page.getByTestId("stop-view-toggle").click();
  await expect(page.getByTestId("stop-carousel")).toBeVisible();
});
