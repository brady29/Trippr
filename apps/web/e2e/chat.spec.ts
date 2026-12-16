import { expect, test, type Browser, type Page } from "@playwright/test";
import { E2E_API_URL } from "../playwright.config";

/** Trip chat (feature 7): two members in two browsers see each other's messages live. */
test.describe.configure({ mode: "serial" });

let tripId = "";
let ownerToken = "";
let friendToken = "";

test.beforeAll(async ({ request }) => {
  const login = async (name: string) => (await (await request.post(`${E2E_API_URL}/auth/dev-login`, { data: { name } })).json()).token as string;
  ownerToken = await login("Chat Owner E2E");
  friendToken = await login("Robin Friend");
  const owner = { authorization: `Bearer ${ownerToken}` };
  const trip = await (await request.post(`${E2E_API_URL}/trips`, { headers: owner, data: { name: "Chat test", startDate: "2027-10-01", travellers: 2 } })).json();
  tripId = trip.id;
  const invite = await (await request.post(`${E2E_API_URL}/trips/${tripId}/invites`, { headers: owner, data: { role: "editor" } })).json();
  await request.post(`${E2E_API_URL}/invites/${invite.token}/accept`, { headers: { authorization: `Bearer ${friendToken}` } });
});

async function open(browser: Browser, token: string): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.addInitScript((t) => window.localStorage.setItem("trippr.token", t), token);
  await page.goto(`/trips/${tripId}/chat`);
  await expect(page.getByTestId("chat-panel")).toBeVisible();
  return page;
}

test("two members chat live, with a mention and a badge", async ({ browser }) => {
  const owner = await open(browser, ownerToken);
  const friend = await open(browser, friendToken);

  await owner.getByTestId("chat-input").fill("Hot pot in Chengdu? @Robin");
  await owner.getByTestId("chat-send").click();
  await expect(owner.getByTestId("chat-message").filter({ hasText: "Hot pot in Chengdu?" })).toBeVisible();
  // Live: the friend sees it without reloading.
  await expect(friend.getByTestId("chat-message").filter({ hasText: "Hot pot in Chengdu?" })).toBeVisible();

  await friend.getByTestId("chat-input").fill("Yes please");
  await friend.getByTestId("chat-input").press("Enter");
  await expect(owner.getByTestId("chat-message").filter({ hasText: "Yes please" })).toBeVisible();

  // Away from the chat, a new message shows as unread on the Chat tab.
  await friend.goto(`/trips/${tripId}/todos`);
  await owner.getByTestId("chat-input").fill("Booking it now");
  await owner.getByTestId("chat-send").click();
  await expect(friend.getByTestId("chat-unread")).toHaveText("1");

  await owner.context().close();
  await friend.context().close();
});
