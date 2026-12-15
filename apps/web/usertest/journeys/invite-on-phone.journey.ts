import { expect, test, WAY_IN } from "../fixtures";
import { target } from "../target";
import { E2E_OWNER_INVITE } from "../../playwright.config";

/**
 * A friend gets an invite link in a group chat and opens it on their phone,
 * signed out. Do they see whose trip it is and how to join, on one screen?
 * Accepting uses up the seeded invite, so it only runs on the local stack.
 */
test("Friend opens an invite link on a phone", async ({ user, page, isMobile }) => {
  test.skip(!target.canWrite, "Uses up an invite, so it runs only on the local throwaway stack");
  test.skip(!isMobile, "This person is on a phone");

  await user.step("Open the invite link, signed out", () => page.goto(`/invite/${E2E_OWNER_INVITE}`).then(() => {}), { required: true });

  await user.step("See how to join without scrolling", async () => {
    const field = page.getByLabel(WAY_IN.name);
    await expect(field).toBeVisible();
    const box = await field.boundingBox();
    const height = page.viewportSize()!.height;
    if (!box || box.y + box.height > height) user.flag("high", "invite-sign-in-below-fold", `The sign-in on the invite page is below the first ${height}px screen`);
  });

  await user.step("Sign in and join the trip", async () => {
    await page.getByLabel(WAY_IN.name).fill("Sam on a phone");
    await page.getByRole("button", { name: WAY_IN.signIn }).last().click();
    await expect(page.getByLabel(WAY_IN.name)).toHaveCount(0, { timeout: 20_000 });
    const join = page.getByRole("button", { name: /join|accept/i }).filter({ visible: true }).first();
    if (await join.count()) await join.click();
    await page.waitForURL(/\/trips\/|\/routes\//, { timeout: 30_000 });
  });

  await user.step("Look at the trip home", () => user.scroll(0));
});
