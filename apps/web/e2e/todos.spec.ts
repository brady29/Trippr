import { expect, test } from "@playwright/test";
import { E2E_API_URL } from "../playwright.config";

/** Trip to-dos: suggestions for the route, group and each-person to-dos, and ticking them off. */
test.describe.configure({ mode: "serial" });

let token = "";
let tripId = "";

test.beforeAll(async ({ request }) => {
  const login = await request.post(`${E2E_API_URL}/auth/dev-login`, { data: { name: "Todo Owner" } });
  token = (await login.json()).token;
  const headers = { authorization: `Bearer ${token}` };
  const trip = await (
    await request.post(`${E2E_API_URL}/trips`, {
      headers,
      data: { name: "Todo test", startDate: "2027-10-01", travellers: 2, mustDos: [{ cityCode: "BJS", title: "Great Wall", from: "2027-10-03", to: "2027-10-03" }] },
    })
  ).json();
  tripId = trip.id;
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript((t) => window.localStorage.setItem("trippr.token", t), token);
});

test("adds a suggestion and a to-do of your own, and ticks them off", async ({ page }) => {
  await page.goto(`/trips/${tripId}/todos`);
  const suggestions = page.getByTestId("todo-suggestions");
  await expect(suggestions).toContainText("A VPN that works in mainland China");
  await suggestions.getByRole("button", { name: "Add Travel insurance" }).click();
  await expect(page.getByTestId("todo").filter({ hasText: "Travel insurance" })).toContainText("Everyone · 0 of 1 done");
  await expect(suggestions).not.toContainText("Travel insurance");

  const add = page.getByTestId("add-todo");
  await add.getByLabel("New to-do").fill("Book the Great Wall shuttle");
  await add.getByRole("button", { name: "Add" }).click();
  const shuttle = page.getByTestId("todo").filter({ hasText: "Book the Great Wall shuttle" });
  await expect(shuttle).toBeVisible();
  await shuttle.getByRole("checkbox").check();
  await expect(shuttle).toHaveAttribute("data-complete", "true");

  const insurance = page.getByTestId("todo").filter({ hasText: "Travel insurance" });
  await insurance.getByRole("checkbox").check();
  await expect(insurance.getByTestId("todo-progress")).toContainText("1 of 1 done");
});
