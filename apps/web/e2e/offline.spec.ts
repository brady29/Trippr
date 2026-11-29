import { expect, test, type APIRequestContext } from "@playwright/test";
import { E2E_API_URL } from "../playwright.config";

/** Offline: expenses recorded without a connection wait on the device; saved trips open with no network. */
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
  const login = await request.post(`${E2E_API_URL}/auth/dev-login`, { data: { name: "Offline Owner" } });
  token = (await login.json()).token;
  tripId = (await api<{ id: string }>(request, "post", "/trips", { name: "Offline test", startDate: "2027-10-01", travellers: 1 })).id;
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript((t) => window.localStorage.setItem("trippr.token", t), token);
});

test("an expense recorded offline waits on the device and is sent when the connection is back", async ({ page, context }) => {
  await page.goto(`/trips/${tripId}/expenses`);
  await expect(page.getByText("Nothing yet.")).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByTestId("offline-banner")).toContainText("offline");

  await page.getByTestId("add-expense").click();
  const form = page.getByTestId("expense-form");
  await form.getByLabel("What was it?").fill("Train snacks");
  await form.getByLabel("Amount").fill("12.50");
  await form.getByTestId("save-expense").click();
  await expect(form).toBeHidden();
  await expect(page.getByTestId("outbox-item")).toContainText("Train snacks, 12.50 CAD");

  await context.setOffline(false);
  await expect(page.getByTestId("outbox")).toBeHidden({ timeout: 15_000 });
  await expect(page.getByTestId("expense")).toContainText("Train snacks");
});

test("a trip saved for offline opens with no network", async ({ page, context }) => {
  test.skip(!process.env.CI, "The service worker is only installed by the production build (CI runs it).");
  await page.goto(`/trips/${tripId}`);
  await page.getByTestId("save-offline-button").click();
  await expect(page.getByTestId("saved-at")).toBeVisible({ timeout: 60_000 });

  await context.setOffline(true);
  await page.goto(`/trips/${tripId}/expenses`);
  await expect(page.getByTestId("offline-banner")).toBeVisible();
  await expect(page.getByTestId("expense")).toContainText("Train snacks");
  await page.goto(`/trips/${tripId}/bookings`);
  await expect(page.getByRole("heading", { name: /Bookings/i }).first()).toBeVisible();
  await context.setOffline(false);
});
