import { expect, test, WAY_IN } from "../fixtures";

/**
 * Someone hears about Trippr and opens it for the first time, signed out.
 * Do they see what it is and how to get in, on the first screen?
 */
test("First visit, signed out", async ({ user, page }) => {
  await user.step("Open Trippr", () => page.goto("/").then(() => {}), { required: true });

  await user.step("See a way in on the first screen, without scrolling", async () => {
    const ways = page.getByRole("button", { name: new RegExp(`${WAY_IN.demo.source}|sign in|get started`, "i") });
    await expect(ways.first()).toBeVisible();
    const viewport = page.viewportSize()!;
    let onScreen = 0;
    for (const b of await ways.all()) {
      const box = await b.boundingBox();
      if (box && box.y + box.height <= viewport.height) onScreen++;
    }
    if (!onScreen) user.flag("high", "sign-in-below-fold", `Signing in and the demo are both below the first ${viewport.height}px screen`);
  });

  await user.step("Scroll to the bottom of the welcome page", async () => {
    await user.scroll(20_000);
  });

  await user.step("Read the quick guide", async () => {
    await page.goto("/guide");
    await expect(page.locator("main, body").first()).toContainText(/\w{3,}/);
  });

  await user.step("Check where the data comes from", async () => {
    await page.goto("/data");
    await expect(page.locator("main, body").first()).toContainText(/\w{3,}/);
  });
});
