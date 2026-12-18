import type { RouteView } from "@gadaboo/contracts";
import { expect, test } from "@playwright/test";
import { E2E_API_URL } from "../playwright.config";

/**
 * What the group said yes to in Gadaboo Taste is suggested on the stop: one tap plans it. Nothing is planned by
 * itself. Runs on its own trip, so no other test's plans change.
 */
test.describe.configure({ mode: "serial" });

let token = "";
let routeId = "";
let tripId = "";
const auth = () => ({ authorization: `Bearer ${token}` });

test.beforeAll(async ({ request }) => {
  const login = await request.post(`${E2E_API_URL}/auth/dev-login`, { data: { name: "Liked Ideas" } });
  token = (await login.json()).token;
  const trip = await (
    await request.post(`${E2E_API_URL}/trips`, {
      headers: auth(),
      data: { name: "Liked ideas", startDate: "2027-11-01", travellers: 2, mustDos: [{ cityCode: "TYO", title: "Tokyo Motor Show", from: "2027-11-03", to: "2027-11-03" }] },
    })
  ).json();
  tripId = trip.id;
  routeId = trip.routeId;
  const add = async (title: string, vote: -1 | 0 | 1, extra: Record<string, unknown> = {}) => {
    const res = await request.post(`${E2E_API_URL}/activities`, { headers: auth(), data: { tripId, cityCode: "TYO", title, ...extra } });
    const { id } = await res.json();
    if (vote) expect((await request.put(`${E2E_API_URL}/activities/${id}/vote`, { headers: auth(), data: { value: vote } })).status()).toBe(200);
  };
  await add("Liked ramen alley", 1);
  await add("Liked rooftop view", 1);
  await add("Passed on karaoke", -1);
  await add("Nobody voted on this", 0);
  // A yes for something on a date the stop isn't there for is not suggested.
  await add("Liked fireworks next year", 1, { when: { on: "2028-08-01" } });
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript((t) => window.localStorage.setItem("trippr.token", t), token);
  // These tests read every stop at once: the list view, not the carousel (carousel.spec.ts covers that).
  await page.addInitScript(() => window.localStorage.setItem("trippr.stopView", "list"));
});

test("ideas the group said yes to are suggested on the stop, and one tap plans one", async ({ page, request }) => {
  await page.goto(`/trips/${tripId}/routes/${routeId}`);
  const tokyo = page.locator('[data-testid="stop-card"][data-city="TYO"]').first();
  const liked = tokyo.getByTestId("liked-ideas");
  await expect(liked).toContainText("The group said yes:");
  await expect(liked.getByTestId("liked-idea")).toHaveText([/Liked ramen alley/, /Liked rooftop view/]);
  await expect(liked).not.toContainText("karaoke");
  await expect(liked).not.toContainText("Nobody voted");
  await expect(liked).not.toContainText("fireworks");

  // Nothing was planned by itself.
  const planned = async () => {
    const view = (await (await request.get(`${E2E_API_URL}/routes/${routeId}`, { headers: auth() })).json()) as RouteView;
    return view.stops.find((s) => s.city.code === "TYO")!.planned.map((p) => p.title);
  };
  expect(await planned()).not.toContain("Liked ramen alley");

  await liked.getByRole("button", { name: "Plan Liked ramen alley in Tokyo: 1 said yes" }).click();
  // It moves from the suggestions to the plans.
  await expect(liked.getByTestId("liked-idea")).toHaveText([/Liked rooftop view/]);
  await expect(tokyo.getByRole("region", { name: "Plans in Tokyo" })).toContainText("Liked ramen alley");
  await expect.poll(planned).toContain("Liked ramen alley");
  await page.reload();
  await expect(page.locator('[data-testid="stop-card"][data-city="TYO"]').first().getByTestId("liked-idea")).toHaveText([/Liked rooftop view/]);
});

test("a stop says what its dates are usually like there, and flags a hot, rainy time of year", async ({ page }) => {
  // The weather archive is never called in tests: the API's answer is stood in for here.
  const month = (m: number, highC: number, lowC: number, rainDays: number) => ({ month: m, highC, lowC, rainMm: rainDays * 10, rainDays });
  let hot = false;
  await page.route(`${E2E_API_URL}/climate?*`, (route) =>
    route.fulfill({
      json: {
        items: { TYO: Array.from({ length: 12 }, (_, i) => (hot ? month(i + 1, 33.2, 26.1, 18) : month(i + 1, 17.4, 9.2, 6))) },
        source: "Averages for 2016 to 2025 from Open-Meteo (ERA5 reanalysis), CC BY 4.0",
      },
    }),
  );
  await page.goto(`/trips/${tripId}/routes/${routeId}`);
  const tokyo = page.locator('[data-testid="stop-card"][data-city="TYO"]').first();
  const climate = tokyo.getByTestId("stop-climate");
  // Nov 1 to Nov 5: five days, about one of them wet.
  await expect(climate).toContainText("17° / 9° · rain 1 of 5 days");
  await expect(climate).toContainText("Usually about 17° by day and 9° at night in November, with rain on about 1 of your 5 days.");
  await expect(climate).toHaveAttribute("title", /Open-Meteo/);
  await expect(climate).not.toHaveAttribute("data-feel", /.+/);

  hot = true;
  await page.reload();
  const again = page.locator('[data-testid="stop-card"][data-city="TYO"]').first().getByTestId("stop-climate");
  await expect(again).toContainText("33° / 26° · rain 3 of 5 days · hot · rainy season");
  await expect(again).toHaveAttribute("data-feel", "hot");
});
