import type { MediaResponse } from "@gadaboo/contracts";
import { expect, test, type Page } from "@playwright/test";
import { E2E_API_URL } from "../playwright.config";

/**
 * Photo cards in the Gadaboo Taste feed: photos fill the card with their credit, a swipe left or right moves through
 * them without voting, and a clip the group shared plays in the platform's player, where a tap pauses and plays it. The media endpoint is stubbed for the photos (the real one
 * reads Wikimedia Commons), and answers for real for the shared clip. YouTube's player is replaced by a small page
 * that speaks its messages, so no test loads YouTube and a test can make it refuse to start by itself.
 */
test.describe.configure({ mode: "serial" });

let token = "";
let tripId = "";
let photoId = "";
let clipId = "";
/** "allowed": the player starts when asked to. "blocked": it only starts from a tap on its own button, like a phone that refuses autoplay. */
let player: "allowed" | "blocked" = "allowed";

const fakePlayer = (mode: string) => `<!doctype html><body style="margin:0;background:#123">
<button id="play" style="position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);font-size:24px">play</button>
<script>
  let state = -1;
  // Like a phone that refuses autoplay: the player obeys "play" only once someone has tapped it.
  let obeys = "${mode}" === "allowed";
  const say = () => parent.postMessage(JSON.stringify({ event: "infoDelivery", info: { playerState: state } }), "*");
  addEventListener("message", (e) => {
    let m; try { m = JSON.parse(e.data); } catch { return; }
    if (m.event === "listening") say();
    if (m.event === "command" && m.func === "playVideo" && obeys) { state = 1; say(); }
    if (m.event === "command" && m.func === "pauseVideo" && state === 1) { state = 2; say(); }
  });
  document.getElementById("play").onclick = () => { obeys = true; state = 1; say(); };
</script></body>`;
const auth = () => ({ authorization: `Bearer ${token}` });

test.beforeAll(async ({ request }) => {
  const login = await request.post(`${E2E_API_URL}/auth/dev-login`, { data: { name: "Swipe Media" } });
  token = (await login.json()).token;
  const trip = await (
    await request.post(`${E2E_API_URL}/trips`, {
      headers: auth(),
      data: { name: "Swipe media", startDate: "2027-11-01", travellers: 2, mustDos: [{ cityCode: "TYO", title: "Tokyo Motor Show", from: "2027-11-03", to: "2027-11-03" }] },
    })
  ).json();
  tripId = trip.id;
  const photo = await request.post(`${E2E_API_URL}/activities`, { headers: auth(), data: { tripId, cityCode: "TYO", title: "Photo place" } });
  photoId = (await photo.json()).id;
  const clip = await request.post(`${E2E_API_URL}/activities`, { headers: auth(), data: { tripId, cityCode: "TYO", title: "Clip place", url: "https://www.youtube.com/shorts/dQw4w9WgXcQ" } });
  clipId = (await clip.json()).id;
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript((t) => window.localStorage.setItem("trippr.token", t), token);
  await page.route(`${E2E_API_URL}/trips/*/media?*`, async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as MediaResponse;
    const credit = { author: "Tester", licence: "CC BY 4.0", licenceUrl: null, sourceUrl: "https://commons.wikimedia.org/wiki/File:Test.jpg", source: "Wikimedia Commons" };
    if (photoId in body.items) {
      body.items[photoId] = ["/icons/icon-512.png", "/icons/icon-192.png", "/icons/apple-touch-icon.png"].map((url) => ({ kind: "image", url, width: 512, height: 512, credit }));
    }
    // The clip first, then one photo, so a tap that steps the slideshow shows.
    if (clipId in body.items) {
      body.items[clipId] = [...body.items[clipId]!.filter((i) => i.kind === "embed"), { kind: "image", url: "/icons/icon-512.png", width: 512, height: 512, credit }];
    }
    await route.fulfill({ response: res, json: body });
  });
  player = "allowed";
  await page.route("https://www.youtube-nocookie.com/embed/**", (route) => route.fulfill({ contentType: "text/html", body: fakePlayer(player) }));
});

/** The idea filling the feed right now. */
const active = (page: Page) => page.locator('[data-testid="taste-card"][data-active]');
const title = (page: Page) => active(page).locator("h2").innerText();

/** Drag on the card from one point to another, as shares of its width and height. */
async function dragCard(page: Page, from: [number, number], to: [number, number]) {
  const box = (await active(page).boundingBox())!;
  await page.mouse.move(box.x + box.width * from[0], box.y + box.height * from[1]);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * to[0], box.y + box.height * to[1], { steps: 8 });
  await page.mouse.up();
}
const swipeLeft = (page: Page) => dragCard(page, [0.75, 0.3], [0.25, 0.3]);
const swipeRight = (page: Page) => dragCard(page, [0.25, 0.3], [0.75, 0.3]);

/** Down the feed to the idea with this title. */
async function scrollTo(page: Page, name: string) {
  await expect(active(page)).toBeVisible();
  for (let i = 0; i < 10 && (await title(page)) !== name; i++) {
    const was = await title(page);
    await page.keyboard.press("j");
    await expect.poll(() => title(page)).not.toBe(was);
  }
  await expect.poll(() => title(page)).toBe(name);
  // The card counts as showing halfway there; wait for the scroll to settle with it filling the feed.
  const feed = (await page.getByTestId("swipe-deck").boundingBox())!;
  await expect.poll(async () => Math.round((await active(page).boundingBox())!.y - feed.y)).toBe(0);
}

test("photos fill the card, and a swipe left or right moves through them without voting", async ({ page }) => {
  await page.goto(`/trips/${tripId}/swipe`);
  await scrollTo(page, "Photo place");
  const card = active(page);
  await expect(card.getByTestId("swipe-media")).toHaveAttribute("data-kind", "image");
  await expect(card.getByTestId("media-credit")).toHaveText("Photo: Tester · CC BY 4.0 · Wikimedia Commons");
  await expect(card.getByTestId("media-progress").locator("span")).toHaveCount(3);
  // The photo showing, among the one or two kept ready either side of it.
  const img = card.locator('[data-testid="media-slide"][data-current] img');
  await expect(img).toHaveAttribute("src", "/icons/icon-512.png");

  const status = await page.getByTestId("swipe-status").innerText();
  await swipeLeft(page);
  await expect(img).toHaveAttribute("src", "/icons/icon-192.png");
  await swipeRight(page);
  await expect(img).toHaveAttribute("src", "/icons/icon-512.png");
  // It stops at the first one, a short drag stays put, and a tap does nothing to a photo.
  await swipeRight(page);
  await expect(img).toHaveAttribute("src", "/icons/icon-512.png");
  await dragCard(page, [0.5, 0.3], [0.45, 0.3]);
  await card.click({ position: { x: 200, y: 120 } });
  await expect(img).toHaveAttribute("src", "/icons/icon-512.png");
  // The left and right arrow keys go the same way.
  await page.keyboard.press("ArrowRight");
  await expect(img).toHaveAttribute("src", "/icons/icon-192.png");
  await page.keyboard.press("ArrowRight");
  await expect(img).toHaveAttribute("src", "/icons/apple-touch-icon.png");
  await page.keyboard.press("ArrowRight");
  await expect(img).toHaveAttribute("src", "/icons/apple-touch-icon.png");
  await page.keyboard.press("ArrowLeft");
  await expect(img).toHaveAttribute("src", "/icons/icon-192.png");
  // None of that was a vote, and neither is a sideways swipe however long.
  await dragCard(page, [0.97, 0.3], [0.02, 0.3]);
  expect(await page.getByTestId("swipe-status").innerText()).toBe(status);
  await expect.poll(() => title(page)).toBe("Photo place");

  await card.getByTestId("vote-up").click();
  await expect(page.getByTestId("swipe-status")).toContainText("Voted up Photo place");
});

test("a clip the group shared plays on its card", async ({ page }) => {
  await page.goto(`/trips/${tripId}/swipe`);
  await scrollTo(page, "Clip place");
  const card = active(page);
  await expect(card.getByTestId("swipe-media")).toHaveAttribute("data-kind", "embed");
  await expect(card.getByTestId("media-credit")).toContainText("Shared by the group");
  await expect(card.getByTestId("media-credit")).toContainText("Open on YouTube");
  const embed = card.getByTestId("swipe-embed");
  await expect(embed).toHaveAttribute("src", /youtube-nocookie\.com\/embed\/dQw4w9WgXcQ\?autoplay=1&mute=1.*&origin=http/);
  // It starts by itself: the card asks the player to play once it has loaded, and the player says it is playing.
  await expect(embed).toHaveAttribute("data-clip", "playing");
  await expect(embed).toHaveClass(/pointer-events-none/);
  await expect(card.getByTestId("clip-tap-hint")).toHaveCount(0);
  // A tap on the card pauses the clip and the next one plays it again; the player itself is never touched.
  await card.click({ position: { x: 160, y: 250 } });
  await expect(embed).toHaveAttribute("data-wanted", "pause");
  await card.click({ position: { x: 160, y: 250 } });
  await expect(embed).toHaveAttribute("data-wanted", "play");
  await expect(embed).toHaveAttribute("data-clip", "playing");
  await expect(card.getByTestId("swipe-media")).toHaveAttribute("data-kind", "embed");
  // Clips start muted; the speaker turns sound on without moving the feed.
  const sound = card.getByTestId("clip-sound");
  await expect(sound).toHaveAttribute("aria-pressed", "false");
  await sound.click();
  await expect(sound).toHaveAttribute("aria-pressed", "true");
  await expect(sound).toHaveAccessibleName("Turn sound off");
  await expect(card).toContainText("Clip place");
});

test("a clip the phone won't start by itself plays from a tap on the player, and then the card takes the taps", async ({ page }) => {
  player = "blocked";
  await page.goto(`/trips/${tripId}/swipe`);
  await scrollTo(page, "Clip place");
  const card = active(page);
  const embed = card.getByTestId("swipe-embed");
  await expect(card.getByTestId("media-progress").locator("span")).toHaveCount(2);
  // The player loads but says it isn't playing: after a moment a window in the middle of the card belongs to the player.
  await expect(embed).toHaveAttribute("data-clip", "stuck");
  await expect(embed).not.toHaveClass(/pointer-events-none/);
  await expect(card.getByTestId("clip-tap-hint")).toHaveText("Tap the video to play it");

  const box = (await card.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(embed).toHaveAttribute("data-clip", "playing");
  await expect(embed).toHaveClass(/pointer-events-none/);
  await expect(card.getByTestId("clip-tap-hint")).toHaveCount(0);
  await expect.poll(() => title(page)).toBe("Clip place");

  // From here the card hears the taps: one pauses, the next plays, and the clip stays on the card.
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(embed).toHaveAttribute("data-wanted", "pause");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(embed).toHaveAttribute("data-wanted", "play");
  await expect(card.getByTestId("swipe-media")).toHaveAttribute("data-kind", "embed");

  // A swipe left, even one that starts on the clip, goes on to the photo; a swipe right comes back to the clip.
  await swipeLeft(page);
  await expect(card.getByTestId("swipe-media")).toHaveAttribute("data-kind", "image");
  await swipeRight(page);
  await expect(card.getByTestId("swipe-media")).toHaveAttribute("data-kind", "embed");
});

test("a tap on a clip that won't play when asked lets the next tap through to the player", async ({ page }) => {
  player = "blocked";
  await page.goto(`/trips/${tripId}/swipe`);
  await scrollTo(page, "Clip place");
  const card = active(page);
  const embed = card.getByTestId("swipe-embed");
  await expect(embed).toHaveAttribute("data-clip", "loading");
  // Tapped before the three seconds are up: the card asks the player to play, it doesn't, so the window opens at once.
  const box = (await card.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.2);
  await expect(embed).toHaveAttribute("data-clip", "stuck", { timeout: 2000 });
  // While it waits, swiping from outside the window still works.
  await dragCard(page, [0.85, 0.2], [0.3, 0.2]);
  await expect(card.getByTestId("swipe-media")).toHaveAttribute("data-kind", "image");
});

test("on a phone the card fills the screen, a finger swiping sideways changes the photo, and one swiping up moves the feed, never the page @phone", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Touch only");
  await page.goto(`/trips/${tripId}/swipe`);
  await scrollTo(page, "Photo place");
  const card = active(page);
  const img = card.locator('[data-testid="media-slide"][data-current] img');
  await expect(img).toHaveAttribute("src", "/icons/icon-512.png");

  // Full screen: the card is the size of the screen, over the menu, and the page behind it cannot scroll.
  const screen = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
  const box = (await card.boundingBox())!;
  expect(Math.round(box.x)).toBe(0);
  expect(Math.round(box.y)).toBe(0);
  expect(Math.round(box.width)).toBe(screen.w);
  expect(Math.round(box.height)).toBe(screen.h);
  const page0 = () => page.evaluate(() => ({ y: window.scrollY, x: window.scrollX, lock: getComputedStyle(document.documentElement).overflowY, top: window.visualViewport?.offsetTop ?? 0 }));
  expect(await page0()).toEqual({ y: 0, x: 0, lock: "hidden", top: 0 });

  // A finger, not a mouse: this is what a phone sends.
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", x = 0, y = 0) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }] });
  const finger = async (from: [number, number], to: [number, number]) => {
    await touch("touchStart", box.width * from[0], box.height * from[1]);
    for (let i = 1; i <= 10; i++) await touch("touchMove", box.width * (from[0] + ((to[0] - from[0]) * i) / 10), box.height * (from[1] + ((to[1] - from[1]) * i) / 10));
    await touch("touchEnd");
  };
  await finger([0.8, 0.3], [0.2, 0.3]);
  await expect(img).toHaveAttribute("src", "/icons/icon-192.png");
  expect(await page0()).toEqual({ y: 0, x: 0, lock: "hidden", top: 0 });
  await finger([0.2, 0.3], [0.8, 0.3]);
  await expect(img).toHaveAttribute("src", "/icons/icon-512.png");
  // Pulling right on the first photo goes nowhere, and still moves nothing behind it.
  await finger([0.2, 0.3], [0.9, 0.3]);
  await expect(img).toHaveAttribute("src", "/icons/icon-512.png");
  expect(await page0()).toEqual({ y: 0, x: 0, lock: "hidden", top: 0 });

  // Up scrolls the feed on, and the page behind still doesn't move.
  const feed = page.getByTestId("swipe-deck");
  const at = await feed.evaluate((el) => el.scrollTop);
  await finger([0.6, 0.7], [0.6, 0.2]);
  await expect.poll(() => feed.evaluate((el) => el.scrollTop)).toBeGreaterThan(at);
  expect(await page0()).toEqual({ y: 0, x: 0, lock: "hidden", top: 0 });

  // Leaving puts the page back as it was: other pages scroll again.
  await page.getByTestId("taste-close").click();
  await expect(page).toHaveURL(new RegExp(`/trips/${tripId}$`));
  await expect.poll(() => page.evaluate(() => document.documentElement.style.overflow)).toBe("");
});
