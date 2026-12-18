import { expect, test, type Page } from "@playwright/test";
import { E2E_API_URL, E2E_OWNER_INVITE } from "../playwright.config";

// Feature 4: photos on stop cards and the trip home. The e2e API runs with MEDIA off and a bundle without covers,
// so the route's answer is given covers here and Wikimedia's copies are a small local picture.
// It signs in as "E2E Owner", the account that accepts the seeded trip's single-use owner invite (whichever spec runs first).

test.describe.configure({ mode: "serial" });
// The service worker fetches cover photos itself, and page.route can't see its requests: block it so the stand-ins below are used.
test.use({ serviceWorkers: "block" });

let token = "";

test.beforeAll(async ({ request }) => {
  const login = await request.post(`${E2E_API_URL}/auth/dev-login`, { data: { name: "E2E Owner" } });
  expect(login.ok()).toBeTruthy();
  token = (await login.json()).token;
  const accept = await request.post(`${E2E_API_URL}/invites/${E2E_OWNER_INVITE}/accept`, { headers: { authorization: `Bearer ${token}` } });
  expect([200, 404]).toContain(accept.status());
});

// A 1x1 PNG.
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
const credit = { author: "Kakidai", licence: "CC BY-SA 4.0", licenceUrl: null, sourceUrl: "https://commons.wikimedia.org/wiki/File:Example.jpg", source: "Wikimedia Commons" };

async function withCovers(page: Page) {
  await page.addInitScript((t) => window.localStorage.setItem("trippr.token", t), token);
  // These tests read every stop at once: the list view, not the carousel (carousel.spec.ts covers that).
  await page.addInitScript(() => window.localStorage.setItem("trippr.stopView", "list"));
  await page.route("https://upload.wikimedia.org/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: PIXEL }));
  await page.route(
    (url) => url.href.startsWith(E2E_API_URL) && /\/routes\/[^/]+$/.test(url.pathname),
    async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      for (const stop of body.stops ?? []) stop.city.cover = { file: `${stop.city.name} skyline.jpg`, url: null, width: 4000, height: 3000, credit };
      await route.fulfill({ response: res, json: body });
    },
  );
}

test("stop cards show their city's photo with a credit", async ({ page }) => {
  await withCovers(page);
  await page.goto("/trips/asia-2027/routes/route-main");
  const card = page.getByTestId("stop-card").first();
  await expect(card.getByTestId("stop-cover")).toBeVisible();
  const img = card.getByTestId("stop-cover").locator("img");
  await expect(img).toHaveAttribute("srcset", /320px-.*1280w/);
  await expect(img).toHaveAttribute("data-shown", "true");
  await card.getByTestId("stop-cover").getByRole("button", { name: "Photo credit" }).click();
  await expect(card.getByTestId("media-credit")).toHaveText("Photo: Kakidai · CC BY-SA 4.0 · Wikimedia Commons");
});

test("the trip home shows the route's cities behind the trip's name", async ({ page }) => {
  await withCovers(page);
  await page.goto("/trips/asia-2027");
  await expect(page.getByTestId("cover-strip")).toBeVisible();
  expect(await page.getByTestId("cover-strip").locator("img").count()).toBeGreaterThan(1);
});

test("the activities library has a photo grid @phone", async ({ page, isMobile }) => {
  await withCovers(page);
  await page.goto("/trips/asia-2027/library");
  if (!isMobile) await page.getByTestId("view-grid").click();
  await expect(page.getByTestId("idea-grid")).toBeVisible();
  await expect(page.getByTestId("idea-card").first().getByTestId("photo")).toBeVisible();
  await page.getByTestId("view-list").click();
  await expect(page.getByTestId("activity-list")).toBeVisible();
});
