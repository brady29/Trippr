import type { ActivityPage, RouteView } from "@gadaboo/contracts";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { E2E_API_URL, E2E_OWNER_INVITE } from "../playwright.config";

/** Gadaboo Taste: the feed, its filter and votes, the group taste charts, and the split-flap boards. */
test.describe.configure({ mode: "serial" });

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

/** The idea filling the feed right now. */
const active = (page: Page) => page.locator('[data-testid="taste-card"][data-active]');
const activeTitle = (page: Page) => active(page).locator("h2").innerText();
const filter = (page: Page, name: string) => page.getByTestId("taste-filter").getByRole("button", { name, exact: true });

async function myVote(request: APIRequestContext, city: string, id: string) {
  const res = await request.get(`${E2E_API_URL}/trips/asia-2027/activities/page?city=${city}&limit=100`, { headers: { authorization: `Bearer ${token}` } });
  return ((await res.json()) as ActivityPage).items.find((a) => a.id === id)?.myVote;
}

test("the feed covers the whole trip, and a city is a filter", async ({ page }) => {
  await page.goto("/trips/asia-2027/swipe");
  await expect(filter(page, "Whole trip")).toHaveAttribute("aria-pressed", "true");
  await expect(active(page)).toBeVisible();
  // Ideas from several of the trip's cities, in one feed.
  await expect.poll(async () => new Set(await page.getByTestId("taste-card").evaluateAll((els) => els.map((e) => e.getAttribute("data-city")))).size).toBeGreaterThan(1);

  // Space presses a focused filter, as it would any button.
  await filter(page, "Xi'an").focus();
  await page.keyboard.press(" ");
  await expect(filter(page, "Xi'an")).toHaveAttribute("aria-pressed", "true");
  await expect(filter(page, "Whole trip")).toHaveAttribute("aria-pressed", "false");
  // The feed starts at the city's first idea, not at the end of it.
  await expect(active(page)).toHaveAttribute("data-city", "SIA");
  await expect.poll(async () => [...new Set(await page.getByTestId("taste-card").evaluateAll((els) => els.map((e) => e.getAttribute("data-city"))))]).toEqual(["SIA"]);

  await filter(page, "Whole trip").click();
  await expect(filter(page, "Whole trip")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => new Set(await page.getByTestId("taste-card").evaluateAll((els) => els.map((e) => e.getAttribute("data-city")))).size).toBeGreaterThan(1);
});

test("votes go up and down on the left of the card, and pressing your vote again takes it back", async ({ page, request }) => {
  await page.goto("/trips/asia-2027/swipe");
  await filter(page, "Xi'an").click();
  await expect(active(page)).toHaveAttribute("data-city", "SIA");
  const first = await activeTitle(page);
  const id = (await active(page).getAttribute("data-id"))!;
  const score = active(page).getByTestId("vote-score");
  const up = active(page).getByTestId("vote-up");
  const down = active(page).getByTestId("vote-down");
  const before = Number(await score.innerText());

  // The votes sit down the left of the card.
  const card = (await active(page).boundingBox())!;
  const rail = (await active(page).getByTestId("vote-rail").boundingBox())!;
  expect(rail.x - card.x).toBeLessThan(card.width * 0.2);

  await up.click();
  await expect(up).toHaveAttribute("aria-pressed", "true");
  await expect(score).toHaveText(String(before + 1));
  await expect(page.getByTestId("swipe-status")).toContainText(`Voted up ${first}`);
  await expect.poll(() => myVote(request, "SIA", id)).toBe(1);

  // The same arrow again takes the vote back; the other one switches it.
  await up.click();
  await expect(up).toHaveAttribute("aria-pressed", "false");
  await expect(score).toHaveText(String(before));
  await expect(page.getByTestId("swipe-status")).toContainText(`Took back your vote on ${first}`);
  await expect.poll(() => myVote(request, "SIA", id)).toBe(0);
  await page.keyboard.press("z");
  await expect(down).toHaveAttribute("aria-pressed", "true");
  await expect(score).toHaveText(String(before - 1));
  await page.keyboard.press("a");
  await expect(up).toHaveAttribute("aria-pressed", "true");
  await expect(down).toHaveAttribute("aria-pressed", "false");
  await expect(score).toHaveText(String(before + 1));
  await expect.poll(() => myVote(request, "SIA", id)).toBe(1);
  // Two quick presses on the same arrow: the vote is taken back on screen, and the server ends the same way.
  await up.dblclick();
  await expect(up).toHaveAttribute("aria-pressed", "true");
  await expect(score).toHaveText(String(before + 1));
  await page.keyboard.press("a");
  await page.keyboard.press("a");
  await page.keyboard.press("a");
  await expect(up).toHaveAttribute("aria-pressed", "false");
  await expect(score).toHaveText(String(before));
  await expect.poll(() => myVote(request, "SIA", id)).toBe(0);
  await page.waitForTimeout(500);
  expect(await myVote(request, "SIA", id)).toBe(0);
  await page.keyboard.press("a");
  await expect.poll(() => myVote(request, "SIA", id)).toBe(1);
  // Voting doesn't move the feed on: the idea stays until you scroll.
  expect(await activeTitle(page)).toBe(first);

  // Down to the next idea; must do votes it up and plans it.
  await page.keyboard.press("j");
  await expect.poll(() => activeTitle(page)).not.toBe(first);
  const second = await activeTitle(page);
  await active(page).getByTestId("vote-must").click();
  await expect(page.getByTestId("swipe-status")).toContainText(`Must do: ${second}, planned in Xi'an`);
  await expect(active(page).getByTestId("vote-up")).toHaveAttribute("aria-pressed", "true");
  await expect(active(page).getByTestId("vote-must")).toHaveAttribute("aria-pressed", "true");
  const view = (await (await request.get(`${E2E_API_URL}/routes/route-main`, { headers: { authorization: `Bearer ${token}` } })).json()) as RouteView;
  expect(view.stops.find((s) => s.city.code === "SIA")!.planned.map((p) => p.title)).toContain(second);
  // And back up to the first, still voted up.
  await page.keyboard.press("k");
  await expect.poll(() => activeTitle(page)).toBe(first);
  await expect(active(page).getByTestId("vote-up")).toHaveAttribute("aria-pressed", "true");

  // The end of a city's feed offers the next city.
  const feed = page.getByTestId("swipe-deck");
  for (let i = 0; i < 20 && !(await page.getByTestId("swipe-done").count()); i++) {
    await feed.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
    await page.waitForTimeout(150);
  }
  await expect(page.getByTestId("swipe-done")).toContainText("That's every idea in Xi'an");
  await page.getByRole("button", { name: /^Next: / }).click();
  await expect(filter(page, "Chongqing")).toHaveAttribute("aria-pressed", "true");
});

test("the group taste charts show counts, never who voted", async ({ page, request }) => {
  await page.goto("/trips/asia-2027/swipe");
  // The cards take the whole screen; the group's taste opens over them, and Escape goes back to the cards.
  await page.getByTestId("taste-open").click();
  const sheet = page.getByRole("dialog", { name: "Group taste" });
  const taste = sheet.getByTestId("group-taste");
  await expect(taste.getByTestId("consensus-chart").locator("g[role=img]").first()).toBeVisible();
  await expect(taste.getByTestId("taste-radar")).toBeVisible();
  await expect(taste.getByTestId("taste-radar")).toHaveAttribute("aria-label", /for you/);
  // The API gives counts only.
  const page1 = await (await request.get(`${E2E_API_URL}/trips/asia-2027/activities/page?scope=mine&limit=5`, { headers: { authorization: `Bearer ${token}` } })).json();
  for (const item of page1.items) {
    expect(typeof item.ups).toBe("number");
    expect(JSON.stringify(item)).not.toMatch(/voters|votedBy|userId/);
  }
  // While it is open the keys belong to it: A is not a vote.
  const status = await page.getByTestId("swipe-status").innerText();
  await page.keyboard.press("a");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  expect(await page.getByTestId("swipe-status").innerText()).toBe(status);
  await expect(page.getByTestId("taste-open")).toBeFocused();
  // The way out goes back to Home.
  await page.getByTestId("taste-close").click();
  await expect(page).toHaveURL(/\/trips\/asia-2027$/);
  await page.goto("/trips/asia-2027/library");
  await page.getByTestId("taste-toggle").click();
  await expect(page.getByTestId("group-taste")).toBeVisible();
});

test("board titles turn like split flaps and land on the text", async ({ page }) => {
  await page.goto("/trips/asia-2027/bookings");
  const tiles = page.locator("h1").getByTestId("flap");
  await expect.poll(async () => (await tiles.allInnerTexts()).join("")).toBe("BOOKED");
});

test("with reduced motion the board shows the text at once", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/trips/asia-2027/bookings");
  const tiles = page.locator("h1").getByTestId("flap");
  await expect(tiles.first()).toBeVisible();
  expect((await tiles.allInnerTexts()).join("")).toBe("BOOKED");
});

test("on a phone, a finger up moves to the next idea and a sideways drag never makes the page wider than the screen @phone", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Touch only: on a phone a wider page can be panned and zooms out, so the whole view moved with the swipe");
  await page.goto("/trips/asia-2027/swipe");
  await filter(page, "Hanoi").click();
  await expect(active(page)).toHaveAttribute("data-city", "HAN");
  const widths = () => page.evaluate(() => ({ page: document.documentElement.scrollWidth, screen: document.documentElement.clientWidth, viewport: window.innerWidth, panned: window.visualViewport?.offsetLeft ?? 0 }));
  const atRest = await widths();
  expect(atRest.page).toBe(atRest.screen);
  const first = await activeTitle(page);

  const box = (await active(page).boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height * 0.3;
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", dx = 0, dy = 0) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: x + dx, y: y + dy, id: 1 }] });
  await touch("touchStart");
  for (let dx = 20; dx <= 240; dx += 20) await touch("touchMove", dx);
  expect(await widths()).toEqual(atRest);
  await touch("touchEnd");
  expect(await widths()).toEqual(atRest);
  // Sideways is never a vote.
  await expect(page.getByTestId("swipe-status")).toHaveText("");

  // A finger pushing up scrolls the feed on to the next idea, and the page stays the width of the screen.
  await touch("touchStart");
  for (let dy = -30; dy >= -box.height * 0.6; dy -= 30) await touch("touchMove", 0, dy);
  await touch("touchEnd");
  await expect.poll(() => activeTitle(page)).not.toBe(first);
  expect(await widths()).toEqual(atRest);
});
