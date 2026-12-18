import type { Area, Hotel, RouteView } from "@gadaboo/contracts";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { E2E_API_URL, E2E_OWNER_INVITE } from "../playwright.config";

/**
 * Slices 2 and 3 of the route builder, on a copy of Main: fixes on the stop
 * card, the ticket home, Next to book with "Did you book it?", smart add
 * stop, pace, the compact view and trip setup with must-dos.
 */
test.describe.configure({ mode: "serial" });

let token = "";
let routeId = "";
const auth = () => ({ authorization: `Bearer ${token}` });

async function api<T>(request: APIRequestContext, method: "get" | "post" | "put", path: string, data?: unknown): Promise<T> {
  const res = await request[method](`${E2E_API_URL}${path}`, { headers: auth(), data });
  expect(res.ok(), `${method.toUpperCase()} ${path}: ${res.status()} ${await res.text()}`).toBeTruthy();
  return (await res.json()) as T;
}

test.beforeAll(async ({ request }) => {
  const login = await request.post(`${E2E_API_URL}/auth/dev-login`, { data: { name: "E2E Owner" } });
  token = (await login.json()).token;
  const accept = await request.post(`${E2E_API_URL}/invites/${E2E_OWNER_INVITE}/accept`, { headers: auth() });
  expect([200, 404]).toContain(accept.status());

  let view = await api<RouteView>(request, "post", "/trips/asia-2027/routes", { fromRouteId: "route-main", name: "Builder e2e" });
  routeId = view.route.id;
  // A hotel in Hong Kong booked a day later than the plan has it (Sep 25 to 28, plan Sep 24 to 27).
  const hkg = view.stops.find((s) => s.city.code === "HKG")!;
  const [area] = await api<Area[]>(request, "get", "/cities/HKG/areas?tripId=asia-2027");
  const hotel = await api<Hotel>(request, "post", "/hotels", { tripId: "asia-2027", areaId: area!.id, name: "Harbour Lane Inn", priceCadPerNight: 80 });
  view = await api<RouteView>(request, "put", `/stops/${hkg.id}/stays/${hotel.id}`, { status: "booked", arrive: "2027-09-25", depart: "2027-09-28", version: view.route.version });
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript((t) => window.localStorage.setItem("trippr.token", t), token);
  // These tests read every stop at once: the list view, not the carousel (carousel.spec.ts covers that).
  await page.addInitScript(() => window.localStorage.setItem("trippr.stopView", "list"));
});

const open = (page: Page) => page.goto(`/trips/asia-2027/routes/${routeId}`);
const card = (page: Page, city: string) => page.locator(`[data-testid="stop-card"][data-city="${city}"]`);

test("a hotel booked for other dates shows on its stop with a fix that keeps the other bookings", async ({ page }) => {
  await open(page);
  const hkg = card(page, "HKG");
  await expect(hkg.getByTestId("pin")).toHaveAttribute("data-holds", "false");
  const issue = hkg.locator('[data-testid="issue"][data-kind="stay-dates"]');
  await expect(issue).toContainText("Harbour Lane Inn is booked for other dates");
  const fix = issue.getByTestId("fix").first();
  await expect(fix).toHaveText(/^Move a night from .+ to .+$/);
  const home = await page.getByTestId("home-date").innerText();
  await fix.click();
  await expect(hkg.getByTestId("pin")).toHaveAttribute("data-holds", "true");
  await expect(hkg.getByTestId("stop-dates")).toContainText("Sat Sep 25");
  await expect(page.getByTestId("home-date")).toHaveText(home);
  await expect(page.getByTestId("change-bar")).toContainText("Harbour Lane Inn back on its booked dates");
});

test("Next to book puts the flight home first, and 'Did you book it?' opens the form when you come back", async ({ page, context }) => {
  await open(page);
  const first = page.getByTestId("next-item").first();
  await expect(first).toHaveAttribute("data-kind", "home");
  await expect(first).toContainText("Flight home");
  // A stop whose hotel is booked never asks for one.
  await expect(page.locator('[data-testid="next-item"]').filter({ hasText: "Hotel in Hong Kong" })).toHaveCount(0);

  // Open a search from a hotel item, come back, and say yes.
  await page.getByRole("button", { name: /^Show all/ }).click();
  const hotelItem = page.locator('[data-testid="next-item"][data-kind="stay"]').first();
  await hotelItem.getByRole("button", { name: "Search" }).click();
  const popup = context.waitForEvent("page");
  await hotelItem.getByRole("link").first().click();
  await (await popup).close();
  await page.waitForTimeout(1700);
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const prompt = page.getByTestId("booked-prompt");
  await expect(prompt).toContainText("Did you book the hotel in");
  await prompt.getByRole("button", { name: "Yes, add it" }).click();
  await expect(page.getByRole("dialog", { name: /^Where to stay in / })).toBeVisible();
  await page.keyboard.press("Escape");

  // "I booked it" on the flight home opens the ticket form in Getting home.
  await first.getByRole("button", { name: "I booked it" }).click();
  // The form is open: its own button ("Add ticket"), not the "Add a ticket" link that opens it.
  await expect(page.getByTestId("home-card").getByRole("button", { name: "Add ticket", exact: true })).toBeVisible();
});

test("a booked flight home fixes the home date: the last stop has to trade", async ({ page, request }) => {
  const view = await api<RouteView>(request, "get", `/routes/${routeId}`);
  await api<RouteView>(request, "post", `/routes/${routeId}/home-legs`, {
    mode: "flight",
    from: { kind: "airport", id: "CNX" },
    to: { kind: "airport", id: "YYZ" },
    number: "TG 961",
    departAt: `${view.checks.returnDate}T18:40+07:00`,
    status: "booked",
    version: view.route.version,
  });
  await open(page);
  await expect(page.getByTestId("home-card")).toHaveAttribute("data-fixed", "true");
  await expect(page.getByTestId("home-pin")).toHaveAttribute("data-holds", "true");
  await card(page, "CNX").getByRole("button", { name: "One more night in Chiang Mai" }).click();
  const panel = card(page, "CNX").getByTestId("trade-panel");
  await expect(panel).toContainText("TG 961");
  await expect(panel.getByTestId("trade-option").first()).toContainText("Take a night from Bangkok");
  await panel.getByRole("button", { name: /^Cancel/ }).click();
  await expect(page.locator('[data-testid="next-item"][data-kind="home"]')).toHaveCount(0);
});

test("smart add stop suggests where a city fits, and a trade so the flight home stays put", async ({ page }) => {
  await open(page);
  await page.getByRole("combobox", { name: "Search for a city to add" }).fill("Macau");
  await page.getByRole("option", { name: /Macau/ }).click();
  const preview = page.getByTestId("add-preview");
  await expect(preview).toContainText("Fits best between Shenzhen and Guangzhou");
  await expect(preview).toContainText("I'd suggest 1 night");
  await expect(page.getByRole("spinbutton", { name: "Nights" })).toHaveValue("1");
  await expect(preview).toContainText("would move Flight TG 961 off its booked dates");
  await expect(preview.getByTestId("add-trade").first()).toBeVisible();
  const home = await page.getByTestId("home-date").innerText();
  await page.getByRole("button", { name: "Add stop" }).click();
  const cities = () => page.getByTestId("stop-card").evaluateAll((cards) => cards.map((c) => (c as HTMLElement).dataset.city));
  await expect.poll(async () => (await cities()).join(" ")).toContain("SZX MFM CAN");
  await expect(page.getByTestId("home-date")).toHaveText(home);
  await expect(page.getByTestId("home-pin")).toHaveAttribute("data-holds", "true");
});

test("pace and the compact view", async ({ page }) => {
  await open(page);
  await expect(card(page, "SEL").getByTestId("pace")).toBeVisible();
  await page.getByTestId("compact-toggle").click();
  await expect(card(page, "SEL")).toHaveAttribute("data-compact", "true");
  await expect(card(page, "HKG")).toContainText("booked");
  await card(page, "SEL").getByRole("button", { name: "Open Seoul" }).click();
  await expect(card(page, "SEL")).not.toHaveAttribute("data-compact", "true");
  // Remembered for next time.
  await page.reload();
  await expect(card(page, "BJS")).toHaveAttribute("data-compact", "true");
  await page.getByTestId("compact-toggle").click();
  await expect(card(page, "BJS")).not.toHaveAttribute("data-compact", "true");
});

test("trip setup drafts a route around the must-dos and checks the home-by date", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Plan a new trip" }).click();
  await page.getByLabel("Trip name").fill("Kansai long weekend");
  await page.getByLabel("Starts").fill("2027-04-01");
  await page.getByLabel("Home by (optional)").fill("2027-04-08");
  await page.getByRole("button", { name: "Next: Where" }).click();
  await page.getByRole("button", { name: "Add a must-do" }).click();
  const row = page.getByTestId("must-dos").locator("li").first();
  await row.getByRole("combobox", { name: "City" }).fill("Kyoto");
  await page.getByRole("option", { name: /Kyoto/ }).click();
  await row.getByLabel("What").fill("Cherry blossoms at Maruyama");
  await row.getByLabel("On", { exact: true }).fill("2027-04-03");
  await page.getByRole("button", { name: "Skip to review" }).click();
  // Without the planner, the must-dos alone draft the route.
  await page.getByRole("checkbox", { name: /Let Gadaboo set it up/ }).uncheck();
  await page.getByRole("button", { name: /^Create trip and draft a route/ }).click();
  await expect(page).toHaveURL(/\/routes\//);
  const kyoto = page.locator('[data-testid="stop-card"][data-city="UKY"]');
  await expect(kyoto).toContainText("Cherry blossoms at Maruyama");
  await expect(kyoto.getByTestId("stop-nights")).toHaveText("7 nights");
  // Past the home-by date: the check says so, with a fix.
  await kyoto.getByRole("button", { name: "One more night in Kyoto" }).click();
  const issue = page.getByTestId("home-card").locator('[data-testid="issue"][data-kind="return-window"]');
  await expect(issue).toContainText("after your latest return");
  await issue.getByTestId("fix").first().click();
  await expect(issue).toHaveCount(0);
});

test("the new-trip quiz sets a trip up: route, stays, flights and a budget check", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Plan a new trip" }).click();
  await page.getByLabel("Trip name").fill("Japan in spring");
  await page.getByLabel("Starts").fill("2027-04-01");
  await page.getByLabel("Home by (optional)").fill("2027-04-13");
  await page.getByRole("combobox", { name: "Flying from (optional)" }).fill("Hong Kong");
  await page.getByRole("option", { name: /Hong Kong/ }).first().click();
  await page.getByRole("button", { name: "Next: Where" }).click();

  const where = page.getByRole("combobox", { name: "Places you want to go" });
  // Enter picks the highlighted match once the list is there.
  await where.fill("Tokyo");
  await expect(page.getByRole("option", { name: /Tokyo/ }).first()).toBeVisible();
  await where.press("Enter");
  await where.fill("Kyoto");
  await expect(page.getByRole("option", { name: /Kyoto/ }).first()).toBeVisible();
  await where.press("Enter");
  await expect(page.getByRole("list", { name: "Places picked" }).getByRole("listitem")).toHaveCount(2);
  await page.getByRole("button", { name: "Food", exact: true }).click();
  await page.getByRole("radio", { name: /Slow/ }).click();
  await page.getByRole("button", { name: "Next: Group and budget" }).click();

  await page.getByLabel("Group size").fill("3");
  await expect(page.getByTestId("quiz-travellers-value")).toHaveText("3 people");
  await page.getByRole("radio", { name: /We have a number/ }).click();
  await page.getByRole("button", { name: "for the whole group" }).click();
  await page.getByLabel("Or type it (CAD)").fill("9000");
  await expect(page.getByText("$3,000 each")).toBeVisible();
  await page.getByRole("button", { name: "Next: Comfort" }).click();

  await page.getByLabel("Flights").fill("2");
  await expect(page.getByTestId("quiz-flight-value")).toHaveText("Premium economy");
  await expect(page.getByTestId("quiz-daily")).toContainText("a day per person");
  await page.getByRole("button", { name: "Next: Review" }).click();
  await expect(page.getByTestId("quiz-review")).toContainText("$9,000 for the group");
  await page.getByRole("button", { name: "Create trip and set it up" }).click();

  await expect(page).toHaveURL(/\/setup$/);
  const result = page.getByTestId("setup-result");
  await expect(result).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("setup-stops").locator(":scope > li")).toHaveCount(2);
  await expect(page.getByTestId("setup-stops")).toContainText("Tokyo");
  await expect(page.getByTestId("setup-stops")).toContainText("Kyoto");
  await expect(page.getByTestId("setup-flights")).toContainText("Hong Kong");
  await expect(result).toContainText("premium economy");
  await expect(page.getByTestId("setup-estimate")).toBeVisible();

  await page.getByRole("link", { name: "Open the route" }).click();
  await expect(page).toHaveURL(/\/routes\//);
  await expect(page.locator('[data-testid="stop-card"][data-city="TYO"]')).toBeVisible();
  await expect(page.getByTestId("style-flight-label")).toHaveText("Premium economy");
});
