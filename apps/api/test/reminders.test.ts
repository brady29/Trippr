import type { RemindersView, RouteView } from "@gadaboo/contracts";
import { addDays } from "@gadaboo/rules";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRepositories } from "../src/repositories";
import { createFlightPrices } from "../src/services/flights/service";
import { digestHtml, type Mailer } from "../src/services/reminders/mailer";
import { runReminders, type ReminderDeps } from "../src/services/reminders/service";
import type { TelegramApi } from "../src/services/telegram/api";
import { client, startHarness, type Harness } from "./harness";

const TRIP = "asia-2027";
let h: Harness;
let owner: { token: string; id: string; api: ReturnType<typeof client> };
let deps: ReminderDeps;
let view: RouteView;
const sentTelegram: { chatId: string; text: string }[] = [];
const sentEmail: { to: string; subject: string; text: string }[] = [];
const log = { info: () => {}, warn: () => {} };

beforeAll(async () => {
  h = await startHarness({ env: { POSTMARK_SERVER_TOKEN: "test-token", REMINDERS_FROM_EMAIL: "trips@example.test", TELEGRAM_BOT_TOKEN: "123456:test-token-abcdefghij", TELEGRAM_WEBHOOK_SECRET: "test-webhook-secret-123" } });
  const login = await client(h.app).post<{ token: string; user: { id: string } }>("/auth/dev-login", { name: "Rem Owner", email: "rem@example.test" });
  owner = { token: login.body.token, id: login.body.user.id, api: client(h.app, login.body.token) };
  await owner.api.post(`/invites/${h.ownerInvite}/accept`);
  const repos = createRepositories(h.db);
  await repos.telegram.link("-1001", TRIP, owner.id, "Trip chat", "group");
  view = (await owner.api.get<RouteView>("/routes/route-main")).body;
  const telegram = {
    sendMessage: async (chatId: string, text: string) => void sentTelegram.push({ chatId, text }),
  } as unknown as TelegramApi;
  const mailer: Mailer = { send: async (m) => void sentEmail.push(m) };
  deps = { repos, flights: createFlightPrices({ config: h.config, repos }), telegram, mailer, publicWebUrl: "https://gadaboo.example" };
});

afterAll(async () => {
  await h?.close();
});

describe("daily reminders", () => {
  it("lets each member opt in to email and editors switch the group chat", async () => {
    let res = await owner.api.get<RemindersView>(`/trips/${TRIP}/reminders`);
    expect(res.status).toBe(200);
    expect(res.body.email).toEqual({ available: true, enabled: false, address: "rem@example.test" });
    expect(res.body.telegram).toMatchObject({ available: true, chats: 1, enabled: true, canChange: true });
    res = await owner.api.put<RemindersView>(`/trips/${TRIP}/reminders`, { email: true });
    expect(res.body.email.enabled).toBe(true);
    expect((await owner.api.put(`/trips/${TRIP}/reminders`, {})).status).toBe(400);
  });

  it("sends the countdown once to the chat and by email, then stays quiet", async () => {
    const today = addDays(view.trip.startDate, -30);
    const first = await runReminders(deps, { today, log });
    expect(first).toMatchObject({ digests: 1, telegramSent: 1, emailsSent: 1, failures: 0 });
    expect(sentTelegram[0]!.chatId).toBe("-1001");
    expect(sentTelegram[0]!.text).toContain("30 days to go");
    expect(sentTelegram[0]!.text).toContain("Still to book");
    expect(sentTelegram[0]!.text).toContain(`https://gadaboo.example/trips/${TRIP}`);
    expect(sentEmail[0]).toMatchObject({ to: "rem@example.test" });
    expect(sentEmail[0]!.subject).toMatch(/30 days to go/);

    const again = await runReminders(deps, { today, log });
    expect(again.digests).toBe(0);
    expect(sentTelegram).toHaveLength(1);
  });

  it("does nothing in a dry run, and respects the group chat switch", async () => {
    const today = addDays(view.trip.startDate, -14);
    const before = sentTelegram.length;
    await runReminders(deps, { today, log, dryRun: true });
    expect(sentTelegram).toHaveLength(before);
    await owner.api.put(`/trips/${TRIP}/reminders`, { telegram: false });
    const res = await runReminders(deps, { today, log });
    expect(res.telegramSent).toBe(0);
    expect(res.emailsSent).toBe(1);
    await owner.api.put(`/trips/${TRIP}/reminders`, { telegram: true });
  });

  it("asks the group to settle up after the trip", async () => {
    const ledger = await owner.api.get(`/trips/${TRIP}/expenses`);
    const guest = await owner.api.post(`/trips/${TRIP}/ledger/guests`, { name: "Pat" });
    await owner.api.post(`/trips/${TRIP}/expenses`, {
      title: "Hostel",
      amount: 10000,
      currency: ledger.body.currency,
      paidBy: owner.id,
      date: view.trip.startDate,
      split: { mode: "equal", people: [owner.id, guest.body.id] },
    });
    const res = await runReminders(deps, { today: addDays(view.checks.returnDate, 1), log });
    expect(res.digests).toBe(1);
    const text = sentTelegram.at(-1)!.text;
    expect(text).toContain("Settle up from the trip");
    expect(text).toContain("Pat pays Rem Owner 50.00");
  });

  it("formats the email as HTML", () => {
    const html = digestHtml("Trip: today's reminders\n\n• 30 days to go\n  Still to book <soon>\n\nhttps://x.test/trips/a");
    expect(html).toContain("<h2");
    expect(html).toContain("<strong>30 days to go</strong>");
    expect(html).toContain("&lt;soon&gt;");
    expect(html).toContain('href="https://x.test/trips/a"');
  });
});

describe("morning brief", () => {
  it("sends today's plan during the trip", async () => {
    const first = view.stops[0]!;
    const res = await runReminders(deps, { today: first.arrive, log });
    expect(res.digests).toBe(1);
    const text = sentTelegram.at(-1)!.text;
    expect(text).toContain(`Today in ${first.city.name}: day`);
    expect(text).toContain("Tonight:");
  });
});
