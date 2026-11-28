import { expect, test, type APIRequestContext } from "@playwright/test";
import { E2E_API_URL } from "../playwright.config";

/** Shared expenses: add one in yen, see the balances, settle up, and change it. */
test.describe.configure({ mode: "serial" });

let token = "";
let tripId = "";
const auth = () => ({ authorization: `Bearer ${token}` });

async function api<T>(request: APIRequestContext, method: "get" | "post", path: string, data?: unknown): Promise<T> {
  const res = await request[method](`${E2E_API_URL}${path}`, { headers: auth(), data });
  expect(res.ok(), `${method.toUpperCase()} ${path}: ${res.status()} ${await res.text()}`).toBeTruthy();
  return (await res.json()) as T;
}

test.beforeAll(async ({ request }) => {
  const login = await request.post(`${E2E_API_URL}/auth/dev-login`, { data: { name: "Ledger Owner" } });
  token = (await login.json()).token;
  // A trip of its own, with a guest who hasn't joined, so the shared trip's ledger is untouched.
  const trip = await api<{ id: string }>(request, "post", "/trips", { name: "Expenses test", startDate: "2027-09-01", travellers: 2 });
  tripId = trip.id;
  await api(request, "post", `/trips/${tripId}/ledger/guests`, { name: "Kai" });
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript((t) => window.localStorage.setItem("trippr.token", t), token);
});

test("an expense in yen splits between two people and settles up", async ({ page }) => {
  await page.goto(`/trips/${tripId}/expenses`);
  await expect(page.getByText("Nothing yet.")).toBeVisible();
  await page.getByTestId("add-expense").click();
  const form = page.getByTestId("expense-form");
  await form.getByLabel("What was it?").fill("Ramen");
  await form.getByLabel("Amount").fill("6000");
  await form.getByLabel("Currency").selectOption("JPY");
  await form.getByLabel("CAD per JPY").fill("0.01");
  // Two people, split equally: 30.00 CAD each in the preview.
  await expect(form.getByTestId("split-people")).toContainText("30.00 CAD");
  await form.getByTestId("save-expense").click();
  await expect(form).toBeHidden();

  await expect(page.getByTestId("expense")).toContainText("Ramen");
  await expect(page.getByTestId("expense")).toContainText("6,000 JPY");
  await expect(page.getByTestId("balances")).toContainText("is owed 30.00 CAD");
  await expect(page.getByTestId("balances")).toContainText("owes 30.00 CAD");
  await expect(page.getByTestId("transfer")).toContainText("Kai pays you");

  await page.getByTestId("mark-paid").click();
  await expect(page.getByText("Everyone is square.")).toBeVisible();
  await expect(page.locator('[data-testid="expense"][data-kind="settlement"]')).toContainText("Kai paid Ledger Owner back");
});

test("an expense can be changed, and exact amounts must add up", async ({ page }) => {
  await page.goto(`/trips/${tripId}/expenses`);
  await page.locator('[data-testid="expense"][data-kind="expense"]').getByRole("button").click();
  const form = page.getByTestId("expense-form");
  await form.getByRole("radio", { name: "Exact amounts" }).click();
  await form.getByLabel("Kai's amount").fill("1000");
  await form.getByTestId("save-expense").click();
  await expect(form.getByTestId("expense-problem")).toContainText("left to assign");
  await form.getByLabel("Ledger Owner's amount").fill("5000");
  await form.getByTestId("save-expense").click();
  await expect(form).toBeHidden();
  // Kai paid back 30.00 but only owed 10.00, so now the owner owes Kai 20.00.
  await expect(page.getByTestId("transfer")).toContainText("You pay Kai");
  await expect(page.getByTestId("transfer")).toContainText("20.00 CAD");
});

test("the bookings page shows today's reminders and where they go", async ({ page }) => {
  await page.goto(`/trips/${tripId}/bookings`);
  const card = page.getByTestId("reminders-card");
  await expect(card).toBeVisible();
  await expect(card.getByTestId("reminders-today")).toContainText("Nothing to nudge about today");
  await expect(card).toContainText("isn't set up on this server");
  await expect(card.getByTestId("reminders-email")).toBeDisabled();
});

test("a booked ticket is recorded as an expense in one go, and then says so", async ({ page, request }) => {
  const headers = auth();
  const view = await (await request.get(`${E2E_API_URL}/trips/${tripId}`, { headers })).json();
  const routeId = view.routes[0].id as string;
  let route = await (await request.get(`${E2E_API_URL}/routes/${routeId}`, { headers })).json();
  route = await (await request.post(`${E2E_API_URL}/routes/${routeId}/stops`, { headers, data: { cityCode: "SIA", nights: 2, version: route.route.version } })).json();
  const sia = route.stops.find((s: { city: { code: string } }) => s.city.code === "SIA");
  const leg = await request.post(`${E2E_API_URL}/stops/${sia.id}/legs`, {
    headers,
    data: { mode: "hsr", from: { kind: "station", id: "stn-beijing-west" }, to: { kind: "station", id: "stn-xian-north" }, number: "G87", departAt: `${sia.arrive}T08:00+08:00`, priceCad: 110, status: "booked", version: route.route.version },
  });
  expect(leg.ok(), await leg.text()).toBeTruthy();

  await page.goto(`/trips/${tripId}/bookings`);
  await page.getByTestId("booking-to-expense").first().click();
  const form = page.getByTestId("expense-form");
  await expect(form.getByLabel("What was it?")).toHaveValue(/G87/);
  await expect(form.getByLabel("Amount")).toHaveValue("220.00");
  await form.getByTestId("save-expense").click();
  await expect(form).toBeHidden();
  await expect(page.getByTestId("expense").filter({ hasText: "G87" })).toBeVisible();

  await page.goto(`/trips/${tripId}/bookings`);
  await expect(page.getByTestId("booking-expensed").first()).toBeVisible();
});
