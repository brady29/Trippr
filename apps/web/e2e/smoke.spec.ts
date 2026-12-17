import { expect, test, type Page } from "@playwright/test";
import { E2E_API_URL, E2E_OWNER_INVITE } from "../playwright.config";

test.describe.configure({ mode: "serial" });

let token = "";

test.beforeAll(async ({ request }) => {
  const login = await request.post(`${E2E_API_URL}/auth/dev-login`, { data: { name: "E2E Owner" } });
  expect(login.ok()).toBeTruthy();
  token = (await login.json()).token;
  // Claim the seeded trip. A 404 means this user already claimed it on a reused server.
  const accept = await request.post(`${E2E_API_URL}/invites/${E2E_OWNER_INVITE}/accept`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect([200, 404]).toContain(accept.status());
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript((t) => window.localStorage.setItem("trippr.token", t), token);
});

const stopCities = (page: Page) =>
  page.getByTestId("stop-card").evaluateAll((cards) => cards.map((c) => (c as HTMLElement).dataset.city));

test("trip home lists the seeded trip's current route and its alternative", async ({ page }) => {
  await page.goto("/trips/asia-2027");
  const cards = page.getByTestId("route-card");
  await expect(cards.filter({ hasText: "Main" }).first()).toBeVisible();
  await expect(cards.filter({ hasText: "With Shanghai" })).toBeVisible();
  await expect(cards.filter({ hasText: "Main" }).first()).toContainText("39");
});

test("add a stop", async ({ page }) => {
  await page.goto("/routes/route-with-shanghai");
  await expect(page.getByTestId("stop-card")).toHaveCount(7);
  await page.getByRole("combobox", { name: "Search for a city to add" }).fill("Chengdu");
  await page.getByRole("option", { name: /Chengdu/ }).click();
  await page.getByRole("button", { name: "Add stop" }).click();
  await expect(page.locator('[data-testid="stop-card"][data-city="CTU"]')).toBeVisible();
  // 32 nights, and 2 for Chengdu (it's not near any stop already on the route).
  await expect(page.getByTestId("total-nights")).toHaveText("34");
});

test("reorder stops and see the dates move", async ({ page }) => {
  await page.goto("/routes/route-with-shanghai");
  await expect(page.locator('[data-testid="stop-card"][data-city="CTU"]')).toBeVisible();
  const before = await stopCities(page);
  const at = before.indexOf("CTU");
  await page.getByRole("button", { name: "Move Chengdu earlier" }).click();
  await expect.poll(() => stopCities(page)).toEqual([...before.slice(0, at - 1), "CTU", before[at - 1], ...before.slice(at + 1)]);
  // Survives a reload, so the server saved it.
  await page.reload();
  await expect.poll(async () => (await stopCities(page)).indexOf("CTU")).toBe(at - 1);
});

test("duplicate a route", async ({ page }) => {
  await page.goto("/trips/asia-2027");
  const main = page.getByTestId("route-card").filter({ has: page.getByRole("link", { name: "Main", exact: true }) });
  await main.getByRole("button", { name: "More actions for Main" }).click();
  await main.getByRole("menuitem", { name: "Duplicate" }).click();
  // Opens the copy straight away.
  await expect(page).toHaveURL(/\/trips\/asia-2027\/routes\/(?!route-main\b)[^/?#]+/);
  await expect(page.getByRole("heading", { level: 1, name: "Main copy" })).toBeVisible();
});

test("compare two routes", async ({ page }) => {
  await page.goto("/trips/asia-2027/compare?a=route-main&b=route-with-shanghai");
  await expect(page.getByTestId("compare-a")).toContainText("Busan");
  await expect(page.getByTestId("compare-b")).toContainText("Shanghai");
  await expect(page.getByTestId("compare-shared")).toContainText("Seoul");
});

test("plan an activity from the city library", async ({ page }) => {
  await page.goto("/routes/route-main");
  const csx = page.locator('[data-testid="stop-card"][data-city="CSX"]');
  await csx.getByRole("button", { name: /^Activities \(\d+ in Changsha\)$/ }).click();
  const drawer = page.getByRole("dialog", { name: "Activities in Changsha" });
  // The checkbox is controlled by the optimistic update, which lands a tick after
  // the click, so click and then wait for it rather than using check().
  const tofu = drawer.getByRole("checkbox", { name: "Plan Stinky tofu on Pozi Street for this stop" });
  await tofu.click();
  await expect(tofu).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(csx).toContainText("Stinky tofu on Pozi Street");
  await page.reload();
  await expect(page.locator('[data-testid="stop-card"][data-city="CSX"]')).toContainText("Stinky tofu on Pozi Street");
});

test("route editor fits a phone screen @phone", async ({ page }) => {
  // Old links redirect into the trip.
  await page.goto("/routes/route-main");
  await expect(page).toHaveURL(/\/trips\/asia-2027\/routes\/route-main/);
  await expect(page.getByTestId("stop-card").first()).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test("the Home map opens with the flight from home, then travels each leg by its own vehicle", async ({ page }) => {
  await page.goto("/trips/asia-2027");
  const map = page.getByTestId("night-map");
  // The opening scene: from where the first ticket leaves (Toronto) to the first stop, by plane.
  const intro = map.getByTestId("night-map-intro");
  await expect(intro).toHaveAttribute("data-from", "Toronto");
  await expect(intro).toContainText("TORONTO");
  await expect(intro.getByTestId("night-map-home-vehicle")).toHaveAttribute("data-kind", "plane");
  await expect(map).toHaveAccessibleName(/from Toronto, Seoul/);
  // The route: a plane on the flights, a train on the rail legs, each shown only on its own legs.
  const kinds = ((await map.getByTestId("night-map-vehicles").getAttribute("data-kinds")) ?? "").split(" ");
  expect(kinds).toContain("plane");
  expect(kinds).toContain("train");
  await expect(map.getByTestId("night-map-plane")).toHaveCount(1);
  await expect(map.locator('[data-testid="night-map-vehicle"][data-kind="train"]')).toHaveCount(1);
  await expect(map.locator('[data-testid="night-map-vehicle"][data-kind="bus"]')).toHaveCount(0);
});

test("with reduced motion the Home map shows the route and nothing moves", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/trips/asia-2027");
  const map = page.getByTestId("night-map");
  await expect(map).toBeVisible();
  await expect(map.locator("svg text").first()).toBeVisible();
  await expect(map.getByTestId("night-map-intro")).toHaveCount(0);
  await expect(map.getByTestId("night-map-vehicles")).toHaveCount(0);
});

test("the left menu folds to icons and slides out on a phone @phone", async ({ page, isMobile }) => {
  test.skip(!isMobile, "On a laptop the menu starts open");
  await page.goto("/trips/asia-2027");
  const menu = page.getByTestId("sidebar");
  await expect(menu).toHaveAttribute("data-fold", "in");
  // Folded: one icon per group, and a group's pages open beside it.
  await expect(menu.getByRole("link", { name: "Gadaboo Taste", exact: true })).toBeVisible();
  await menu.getByRole("button", { name: "Bookings", exact: true }).click();
  await page.getByRole("menuitem", { name: "Expenses" }).click();
  await expect(page).toHaveURL(/\/trips\/asia-2027\/expenses/);
  await page.getByTestId("fold-menu").click();
  await expect(menu).toHaveAttribute("data-fold", "out");
  await menu.getByRole("link", { name: "Map", exact: true }).click();
  await expect(page).toHaveURL(/\/trips\/asia-2027\/map/);
  await expect(menu).toHaveAttribute("data-fold", "in");
});

test("the menu sorts the pages into dropdowns and remembers which are open", async ({ page, isMobile }) => {
  test.skip(isMobile, "On a phone the menu starts folded");
  await page.goto("/trips/asia-2027");
  const menu = page.getByTestId("sidebar");
  // Overview starts open with Home, Route and Map; the rest start closed.
  await expect(menu.getByRole("link", { name: "Home", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(menu.getByRole("link", { name: "Route", exact: true })).toBeVisible();
  await expect(menu.getByRole("link", { name: "Map", exact: true })).toBeVisible();
  await expect(menu.getByRole("link", { name: "Gadaboo Taste", exact: true })).toBeVisible();
  await expect(menu.getByRole("link", { name: "Booked", exact: true })).toHaveCount(0);
  for (const gone of ["Today", "Itinerary", "To-dos", "Swipe ideas"]) await expect(menu.getByRole("link", { name: gone, exact: true })).toHaveCount(0);

  await menu.getByRole("button", { name: "Bookings", exact: true }).click();
  await expect(menu.getByRole("link", { name: "Booked", exact: true })).toBeVisible();
  await expect(menu.getByRole("link", { name: "Expenses", exact: true })).toBeVisible();
  await menu.getByRole("link", { name: "To book", exact: true }).click();
  await expect(page).toHaveURL(/\/trips\/asia-2027\/to-book/);
  await expect(menu.getByRole("link", { name: "To book", exact: true })).toHaveAttribute("aria-current", "page");

  await menu.getByRole("button", { name: "Overview", exact: true }).click();
  await expect(menu.getByRole("link", { name: "Map", exact: true })).toHaveCount(0);
  await page.reload();
  await expect(menu.getByRole("link", { name: "Booked", exact: true })).toBeVisible();
  await expect(menu.getByRole("link", { name: "Map", exact: true })).toHaveCount(0);

  // Arriving on a page opens the dropdown it is in.
  await page.goto("/trips/asia-2027/graph");
  await expect(menu.getByRole("link", { name: "Graph", exact: true })).toHaveAttribute("aria-current", "page");
});

test("To book lists what is still to book on the route, and Booked what is booked", async ({ page }) => {
  await page.goto("/trips/asia-2027/bookings");
  await expect(page.getByRole("heading", { name: "Booked", level: 1 })).toBeVisible();
  await expect(page.getByTestId("to-book")).toHaveCount(0);
  await page.getByTestId("to-book-link").getByRole("link").click();
  await expect(page).toHaveURL(/\/trips\/asia-2027\/to-book/);
  await expect(page.getByLabel("Route")).toBeVisible();
  await expect(page.getByTestId("to-book")).toBeVisible();
  await expect(page.getByTestId("to-book").locator('a[data-provider="booking"]').first()).toHaveAttribute("href", /booking\.com\/searchresults/);
  // Agoda and Trip.com are offered too, for cities whose number on those sites is known.
  await expect(page.getByTestId("to-book").locator('a[data-provider="agoda"]').first()).toHaveAttribute("href", /agoda\.com\/search\?city=\d+&checkIn=\d{4}-\d{2}-\d{2}&los=\d+&rooms=2&adults=4&currency=CAD/);
  await expect(page.getByTestId("to-book").locator('a[data-provider="tripcom-hotels"]').first()).toHaveAttribute("href", /trip\.com\/hotels\/list\?city=\d+&cityName=/);
  await page.getByLabel("Route").selectOption("route-with-shanghai");
  await expect(page).toHaveURL(/route=route-with-shanghai/);
});

test("Inbox turns a pasted link into an activity idea", async ({ page }) => {
  await page.goto("/trips/asia-2027");
  await page.getByRole("button", { name: "Explore", exact: true }).click();
  await page.getByRole("link", { name: "Inbox", exact: true }).click();
  await expect(page).toHaveURL(/\/trips\/asia-2027\/inbox/);
  // The box's label follows what this server can read (links only here, bookings too with the AI reader on).
  await page.getByLabel(/^Paste a (confirmation or a )?link$/).fill("Night view from N Seoul Tower in Seoul\nhttps://www.youtube.com/watch?v=e2e123");
  await page.getByRole("button", { name: "Read it" }).click();
  const item = page.getByTestId("inbox-item").filter({ hasText: "Night view from N Seoul Tower in Seoul" });
  await expect(item).toHaveAttribute("data-status", "applied");
  await expect(item).toContainText("Seoul (stop 1)");
});

test("pin an activity by hand and see its map links", async ({ page }) => {
  await page.goto("/trips/asia-2027/library");
  await page.getByRole("combobox", { name: "Filter by city" }).selectOption("CSX");
  const item = page.getByTestId("activity-item").first();
  await expect(item.getByTestId("place-links").locator('[data-kind="google-maps"]')).toBeVisible();
  // Pinning sits in the activity's "More" menu with Edit and Delete.
  await item.getByRole("button", { name: /^More for / }).click();
  await item.getByRole("menuitem", { name: /on the map$/ }).click();
  const editor = item.getByTestId("place-editor");
  await editor.getByRole("textbox", { name: /Pin location/ }).fill("28.1953, 112.9672");
  await editor.getByRole("button", { name: "Set pin" }).click();
  await expect(editor.getByTestId("place-status")).toHaveText("Pinned by hand");
  // China stops also open in Apple Maps and, once pinned, Amap.
  await expect(item.getByTestId("place-links").locator('[data-kind="amap"]')).toHaveAttribute("href", /position=112\.9672%2C28\.1953/);
  await expect(item.getByTestId("place-links").locator('[data-kind="apple-maps"]')).toBeVisible();
});

test("itinerary lists the route day by day and puts an activity on a day", async ({ page }) => {
  await page.goto("/trips/asia-2027/itinerary?route=route-main");
  const days = page.getByTestId("itinerary-day");
  await expect(days.first()).toBeVisible();
  expect(await days.count()).toBeGreaterThan(35);
  await expect(days.first()).toHaveAttribute("data-kind", "travel");
  // Stinky tofu on Pozi Street was planned in Changsha earlier in this run without a day.
  const tray = page.getByTestId("unscheduled").filter({ hasText: "Changsha" });
  const tofu = tray.getByTestId("itinerary-item").filter({ hasText: "Stinky tofu on Pozi Street" });
  await tofu.getByRole("combobox", { name: "Day for Stinky tofu on Pozi Street" }).selectOption({ index: 1 });
  const csxDay = page.locator('[data-testid="itinerary-day"]').filter({ has: page.getByTestId("itinerary-item").filter({ hasText: "Stinky tofu on Pozi Street" }) });
  await expect(csxDay).toContainText("Changsha");
  await expect(page.getByTestId("unscheduled").filter({ hasText: "Stinky tofu on Pozi Street" })).toHaveCount(0);
});

test("Map tab lists pinned places and shows the assistant's focus", async ({ page }) => {
  await page.goto("/trips/asia-2027/map?route=route-main");
  await expect(page.getByTestId("map-region")).toBeVisible();
  const list = page.getByTestId("map-list");
  await expect(list).toBeVisible();
  await expect(list.locator('[data-type="stop"]').first()).toBeVisible();
  // The Changsha activity pinned by hand earlier in this run is the only one there with a pin of its own; the rest
  // show near the city centre, marked approximate, so nothing is left off the map.
  const pinned = list.locator('[data-testid="map-list-item"][data-type="activity"][data-city="CSX"]:not([data-approximate])').first();
  await expect(pinned).toBeVisible();
  await expect(list.locator('[data-testid="map-list-item"][data-city="CSX"][data-approximate="true"]').first()).toBeAttached();
  await expect(page.getByTestId("map-approximate")).toContainText("shown near the city centre");
  await pinned.click();
  const card = page.getByTestId("map-card");
  await expect(card.getByTestId("place-links").locator('[data-kind="google-maps"]')).toBeVisible();
  // The pin card votes right there, and the heart keeps the place in your Saved list.
  const count = card.getByTestId("pin-vote-count");
  const before = Number(await count.textContent());
  const up = card.getByRole("button", { name: /^Vote up / });
  const wasUp = (await up.getAttribute("aria-pressed")) === "true";
  await up.click();
  await expect(count).toHaveText(String(wasUp ? before - 1 : before + 1));
  await card.getByTestId("pin-save").click();
  await expect(card.getByTestId("pin-save")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("map-saved")).toBeVisible();

  const nodeId = await pinned.getAttribute("data-node-id");
  expect(nodeId).toMatch(/^act:/);
  await page.goto(`/trips/asia-2027/map?route=route-main&focus=${encodeURIComponent(`${nodeId},act:not-a-real-id`)}`);
  await expect(page.getByTestId("map-focus-bar")).toContainText("Showing 1 place from the Gadaboo agent");
  await expect(page.locator(`[data-testid="map-list-item"][data-node-id="${nodeId}"]`)).toHaveAttribute("data-focused", "true");
  await page.getByTestId("map-focus-bar").getByRole("button", { name: "Show everything" }).click();
  await expect(page.getByTestId("map-focus-bar")).toHaveCount(0);
  await expect(page).not.toHaveURL(/focus=/);
});

test("itinerary makes a private calendar link to subscribe to", async ({ page, request }) => {
  await page.goto("/trips/asia-2027/itinerary");
  await page.getByRole("button", { name: "Add to calendar" }).click();
  const panel = page.getByTestId("calendar-panel");
  await expect(panel.getByRole("checkbox", { name: /Include booking references/ })).not.toBeChecked();
  await panel.getByRole("button", { name: "Make my calendar link" }).click();
  const link = panel.getByTestId("calendar-link");
  await expect(link).toHaveText(/^webcal:\/\/.+\/cal\/[A-Za-z0-9_-]{43}\.ics$/);
  await expect(panel.getByRole("link", { name: "Google Calendar" })).toHaveAttribute("href", /^https:\/\/calendar\.google\.com\/calendar\/r\?cid=webcal/);
  await expect(panel.getByRole("link", { name: "Apple Calendar" })).toHaveAttribute("href", /^webcal:\/\//);
  const feed = await request.get(`${E2E_API_URL}${new URL((await link.textContent())!.replace(/^webcal:/, "http:")).pathname}`);
  expect(feed.status()).toBe(200);
  expect(await feed.text()).toContain("BEGIN:VEVENT");
});

test("The Gadaboo agent button opens its panel, which says when asking is off @phone", async ({ page }) => {
  await page.goto("/trips/asia-2027/bookings");
  await page.getByTestId("ask-button").click();
  const panel = page.getByTestId("assistant-panel");
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId("assistant-off")).toContainText("switched on here");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
});
