import type { RouteView } from "@trippr/contracts";
import { expect, test } from "@playwright/test";
import { E2E_API_URL } from "../playwright.config";

/**
 * What the group said yes to in Trippr Taste is suggested on the stop: one tap plans it. Nothing is planned by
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
