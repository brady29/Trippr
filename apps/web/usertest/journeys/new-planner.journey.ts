import { expect, test } from "../fixtures";
import { target } from "../target";

/**
 * A first-time planner signs in and tries to get from nothing to "a trip with
 * a route, ideas and a cost", the path the December 5 mock user test timed.
 * It creates data, so it only runs on the local throwaway stack.
 */
test("First-time planner makes a trip", async ({ user, page }, info) => {
  test.skip(!target.canWrite, "Creates a trip, so it runs only on the local throwaway stack");
  // One name per device, so the desktop and phone runs each start with no trips.
  const name = `Robin ${info.project.name}`;

  await user.step("Sign in with a name", () => user.signInLocal(name), { required: true });

  await user.step("Open the new-trip form", async () => {
    const form = page.getByRole("form", { name: "Plan a new trip" });
    if (!(await form.isVisible().catch(() => false))) await page.getByRole("button", { name: /plan a new trip/i }).click();
    await expect(form).toBeVisible();
  }, { required: true });

  await user.step("Name the trip and pick a start date", async () => {
    await page.getByLabel("Trip name").fill("Japan 2027");
    await page.getByLabel(/^Starts/).fill("2027-04-01");
  });

  await user.step("Say where the trip goes", async () => {
    // The places are on the form's second step.
    const where = page.getByRole("combobox", { name: /places you want to go/i });
    if (!(await where.isVisible().catch(() => false))) await page.getByRole("button", { name: /^Next/ }).click();
    for (const city of ["Tokyo", "Osaka"]) {
      await where.fill(city);
      await page.getByRole("option", { name: new RegExp(city) }).first().click();
    }
    await expect(page.getByRole("list", { name: "Places picked" })).toContainText("Osaka");
  }, { required: true });

  await user.step("Go through the rest of the form", async () => {
    for (let i = 0; i < 8; i++) {
      const next = page.getByRole("button", { name: /^Next/ });
      if (!(await next.isVisible().catch(() => false))) break;
      await next.click();
      await page.waitForTimeout(250);
    }
    await expect(page.getByRole("button", { name: /^Create trip/ })).toBeVisible();
  });

  await user.step("Create the trip", async () => {
    await page.getByRole("button", { name: /^Create trip/ }).click();
    await page.waitForURL(/\/trips\/[^/]+/, { timeout: 60_000 });
  }, { required: true });

  await user.step("Wait for the trip to be set up", async () => {
    // Trip setup plans with the built-in rules locally; give it time to show a plan or the trip.
    await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => {});
    const accept = page.getByRole("button", { name: /use this|accept|looks good|create (the )?route|keep this/i }).filter({ visible: true }).first();
    if (await accept.count()) await accept.click();
  });

  await user.step("Open the route and find a cost", async () => {
    const tripPath = new URL(page.url()).pathname.match(/^\/trips\/[^/]+/)![0];
    if (!(await user.openPage("Route", tripPath, `${tripPath}/routes`))) {
      await page.locator(`a[href^="${tripPath}/routes/"]`).filter({ visible: true }).first().click();
    }
    await expect(page.getByTestId("stop-card").first()).toBeVisible();
    const cost = page.getByText(/per person/i).filter({ visible: true }).first();
    if (!(await cost.count())) user.flag("medium", "no-cost", "No per-person cost on the route's first screen");
  });

  await user.step("Add a stop", async () => {
    const search = page.getByRole("combobox", { name: /search for a city to add/i });
    await search.scrollIntoViewIfNeeded();
    await search.fill("Kyoto");
    await page.getByRole("option", { name: /Kyoto/ }).first().click();
    await page.getByRole("button", { name: "Add stop" }).click();
    await expect(page.locator('[data-testid="stop-card"][data-city="UKY"], [data-testid="stop-card"]:has-text("Kyoto")').first()).toBeVisible();
  });
});
