import { expect, test } from "../fixtures";

/**
 * A curious visitor chooses "Look around a sample trip first" and wanders through the
 * real trip: the route, the map, what's booked and what's left, ideas, and
 * today. Read-only, so it runs against any deployment, production included.
 */
test("Demo visitor looks around the trip", async ({ user, page, isMobile }) => {
  await user.step("Choose 'Look around a sample trip first'", () => user.signInDemo(), { required: true });

  let tripPath = "";
  await user.step(
    "Open the trip from My trips",
    async () => {
      const trip = page.locator('a[href^="/trips/"]').filter({ visible: true }).first();
      await trip.click();
      await page.waitForURL(/\/trips\/[^/]+/);
      tripPath = new URL(page.url()).pathname.match(/^\/trips\/[^/]+/)![0];
    },
    { required: true },
  );

  await user.step("Open the route", async () => {
    if (!(await user.openPage("Route", tripPath, `${tripPath}/routes`))) {
      await page.locator(`a[href^="${tripPath}/routes/"]`).filter({ visible: true }).first().click();
    }
    await expect(page.getByTestId("stop-card").first()).toBeVisible();
  });

  await user.step("Scroll down through the stops", async () => {
    await user.scroll(isMobile ? 2_500 : 1_500);
  });

  await user.step("Open a stop's activities", async () => {
    const button = page.getByTestId("stop-card").first().getByRole("button", { name: /^Activities/ });
    await button.click();
    await expect(page.getByRole("dialog").first()).toBeVisible();
  });

  await user.step("Close the activities", async () => {
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  await user.step("Open the map", async () => {
    await user.openPage("Map", `${tripPath}/map`);
    await expect(page.locator("canvas").first()).toBeVisible({ timeout: 30_000 });
    // Let the tiles draw before the screenshot.
    await page.waitForTimeout(2_500);
  });

  await user.step("See what's booked", async () => {
    await user.openPage("Booked", `${tripPath}/bookings`);
  });

  await user.step("See what's left to book", async () => {
    await user.openPage("To book", `${tripPath}/to-book`);
  });

  await user.step("Browse activities", async () => {
    await user.openPage("Activities", `${tripPath}/library`);
  });

  await user.step("Look at the itinerary", async () => {
    // Reached from the trip home's "More for this trip" panel.
    await page.goto(tripPath);
    const link = page.getByRole("link", { name: /^Itinerary/ }).filter({ visible: true }).first();
    if (await link.count()) await link.click();
    else {
      user.flag("medium", "not-found:itinerary", "Couldn't find an Itinerary link on the trip home, so went there by its address");
      await page.goto(`${tripPath}/itinerary`);
    }
    await page.waitForURL(/itinerary/);
  });

  await user.step("Check what's on today", async () => {
    await page.goto(tripPath);
    const link = page.getByRole("link", { name: /^Today/ }).filter({ visible: true }).first();
    if (await link.count()) await link.click();
    else {
      user.flag("medium", "not-found:today", "Couldn't find a Today link on the trip home, so went there by its address");
      await page.goto(`${tripPath}/today`);
    }
    await page.waitForURL(/today/);
  });

  await user.step("Go back to My trips", async () => {
    await user.openPage("My trips", "/");
  });
});
