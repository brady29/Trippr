import type { MediaResponse } from "@trippr/contracts";
import { expect, test, type Page } from "@playwright/test";
import { E2E_API_URL } from "../playwright.config";

/**
 * Photo cards: photos fill the card with their credit, a tap on either side steps through them without voting, and a
 * clip the group shared plays in the platform's player. The media endpoint is stubbed for the photos (the real one
 * reads Wikimedia Commons), and answers for real for the shared clip.
 */
test.describe.configure({ mode: "serial" });

let token = "";
let tripId = "";
let photoId = "";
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
  await request.post(`${E2E_API_URL}/activities`, { headers: auth(), data: { tripId, cityCode: "TYO", title: "Clip place", url: "https://www.youtube.com/shorts/dQw4w9WgXcQ" } });
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript((t) => window.localStorage.setItem("trippr.token", t), token);
  await page.route(`${E2E_API_URL}/trips/*/media?*`, async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as MediaResponse;
    if (photoId in body.items) {
      const credit = { author: "Tester", licence: "CC BY 4.0", licenceUrl: null, sourceUrl: "https://commons.wikimedia.org/wiki/File:Test.jpg", source: "Wikimedia Commons" };
      body.items[photoId] = ["/icons/icon-512.png", "/icons/icon-192.png", "/icons/apple-touch-icon.png"].map((url) => ({ kind: "image", url, width: 512, height: 512, credit }));
    }
    await route.fulfill({ response: res, json: body });
  });
});

const title = (page: Page) => page.getByTestId("swipe-card").locator("h2").innerText();

async function skipTo(page: Page, name: string) {
  for (let i = 0; i < 10 && (await title(page)) !== name; i++) await page.keyboard.press("ArrowDown");
  await expect.poll(() => title(page)).toBe(name);
}

test("photos fill the card, and a tap steps through them without voting", async ({ page }) => {
  await page.goto(`/trips/${tripId}/swipe`);
  await expect(page.getByTestId("swipe-card")).toBeVisible();
  await skipTo(page, "Photo place");
  const card = page.getByTestId("swipe-card");
  await expect(card.getByTestId("photo-card")).toBeVisible();
  await expect(card.getByTestId("media-credit")).toHaveText("Photo: Tester · CC BY 4.0 · Wikimedia Commons");
  await expect(card.getByTestId("media-progress").locator("span")).toHaveCount(3);
  const img = card.getByTestId("swipe-media").locator("img");
  await expect(img).toHaveAttribute("src", "/icons/icon-512.png");

  const status = await page.getByTestId("swipe-status").innerText();
  const box = (await card.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.85, box.y + box.height * 0.4);
  await expect(img).toHaveAttribute("src", "/icons/icon-192.png");
  await page.mouse.click(box.x + box.width * 0.1, box.y + box.height * 0.4);
  await expect(img).toHaveAttribute("src", "/icons/icon-512.png");
  await page.keyboard.press("Space");
  await expect(img).toHaveAttribute("src", "/icons/icon-192.png");
  expect(await page.getByTestId("swipe-status").innerText()).toBe(status);
  await expect.poll(() => title(page)).toBe("Photo place");

  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("swipe-status")).toContainText("Yes to Photo place");
});

test("a clip the group shared plays on its card", async ({ page }) => {
  await page.goto(`/trips/${tripId}/swipe`);
  await expect(page.getByTestId("swipe-card")).toBeVisible();
  await skipTo(page, "Clip place");
  const card = page.getByTestId("swipe-card");
  await expect(card.getByTestId("swipe-media")).toHaveAttribute("data-kind", "embed");
  await expect(card.getByTestId("media-credit")).toContainText("Shared by the group");
  await expect(card.getByTestId("media-credit")).toContainText("Open on YouTube");
  await expect(card.getByTestId("swipe-embed")).toHaveAttribute("src", /youtube-nocookie\.com\/embed\/dQw4w9WgXcQ\?autoplay=1&mute=1/);
  // Clips start muted; the speaker turns sound on without swiping the card away.
  const sound = card.getByTestId("clip-sound");
  await expect(sound).toHaveAttribute("aria-pressed", "false");
  await sound.click();
  await expect(sound).toHaveAttribute("aria-pressed", "true");
  await expect(sound).toHaveAccessibleName("Turn sound off");
  await expect(card).toContainText("Clip place");
});
