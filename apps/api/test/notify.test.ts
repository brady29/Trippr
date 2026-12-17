import { DEFAULT_NOTIFICATION_SETTINGS, type NotificationsView, type PushPayload, type RouteView } from "@gadaboo/contracts";
import { addDays } from "@gadaboo/rules";
import { generateVAPIDKeys } from "web-push";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRepositories, type Repositories } from "../src/repositories";
import { createFlightPrices } from "../src/services/flights/service";
import type { PushSender } from "../src/services/notify/push";
import { createNotifier, type Notice, type Notifier } from "../src/services/notify/service";
import type { Mailer } from "../src/services/reminders/mailer";
import { runReminders } from "../src/services/reminders/service";
import type { TelegramApi } from "../src/services/telegram/api";
import { client, signIn, startHarness, type Harness } from "./harness";

const TRIP = "asia-2027";
const vapid = generateVAPIDKeys();

/** Records each push instead of calling a push service; endpoints in `gone` answer as expired. */
const pushed: { endpoint: string; payload: PushPayload }[] = [];
const gone = new Set<string>();
const pushSender: PushSender = {
  async send(target, payload) {
    if (gone.has(target.endpoint)) return "gone";
    pushed.push({ endpoint: target.endpoint, payload: JSON.parse(payload) as PushPayload });
    return "sent";
  },
};
const telegramSent: { chatId: string; text: string }[] = [];
const telegram = { sendMessage: async (chatId: string, text: string) => void telegramSent.push({ chatId, text }) } as unknown as TelegramApi;
const emails: { to: string; subject: string; text: string }[] = [];
const mailer: Mailer = { send: async (m) => void emails.push(m) };
const log = { info: () => {}, warn: () => {} };

const subscription = (n: number) => ({
  endpoint: `https://push.example.test/send/device-${n}`,
  expirationTime: null,
  keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" },
});

let h: Harness;
let repos: Repositories;
let notifier: Notifier;
let member: Awaited<ReturnType<typeof signIn>>;
let day = "2027-01-10";

const notice = (over: Partial<Notice> = {}): Notice => ({
  kind: "chat_mention",
  tripId: TRIP,
  title: "Sam mentioned you",
  body: "@Rae where should we eat?",
  url: `/trips/${TRIP}`,
  dedupeKey: "mention:msg-1",
  ...over,
});

beforeAll(async () => {
  h = await startHarness({
    env: { VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey, TELEGRAM_BOT_TOKEN: "123456:test-token-abcdefghij" },
    pushSender,
    telegramApi: telegram,
    mailer,
  });
  repos = createRepositories(h.db);
  const login = await client(h.app).post<{ token: string; user: { id: string } }>("/auth/dev-login", { name: "Rae Notify", email: "rae@example.test" });
  member = { token: login.body.token, id: login.body.user.id, api: client(h.app, login.body.token) };
  await member.api.post(`/invites/${h.ownerInvite}/accept`);
  notifier = createNotifier({ store: repos.notify, push: { sender: pushSender, publicKey: vapid.publicKey }, telegram, mailer, publicWebUrl: "https://gadaboo.example", today: () => day });
});

afterAll(async () => {
  await h?.close();
});

describe("notification settings", () => {
  it("gives the public key to anyone", async () => {
    const res = await client(h.app).get("/push/public-key");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ publicKey: vapid.publicKey });
  });

  it("starts from the defaults: mentions and price drops by push, the digest by email", async () => {
    const res = await member.api.get<NotificationsView>("/me/notifications");
    expect(res.status).toBe(200);
    expect(res.body.settings).toEqual(DEFAULT_NOTIFICATION_SETTINGS);
    expect(res.body.kindChannels.digest).toEqual(["push", "email"]);
    expect(res.body.channels).toEqual({
      push: { available: true, devices: 0 },
      telegram: { available: true, chats: 0 },
      email: { available: true, address: "rae@example.test" },
    });
    expect((await client(h.app).get("/me/notifications")).status).toBe(401);
  });

  it("changes only the kinds named, and drops channels a kind can't use", async () => {
    const res = await member.api.patch<NotificationsView>("/me/notifications", { kinds: { chat_message: ["push", "email"], digest: ["telegram", "email"] } });
    expect(res.status).toBe(200);
    expect(res.body.settings).toMatchObject({ chat_message: ["push", "email"], digest: ["email"], chat_mention: ["push"] });
    expect((await member.api.patch("/me/notifications", { kinds: { not_a_kind: ["push"] } })).status).toBe(400);
    expect((await member.api.patch("/me/notifications", { kinds: { chat_message: ["pigeon"] } })).status).toBe(400);
    expect((await member.api.patch("/me/notifications", { kinds: {} })).status).toBe(400);
    const back = await member.api.patch<NotificationsView>("/me/notifications", { kinds: { chat_message: [] } });
    expect(back.body.settings.chat_message).toEqual([]);
  });

  it("keeps the demo account read-only", async () => {
    const demo = client(h.app, (await client(h.app).post<{ token: string }>("/auth/demo")).body.token);
    expect((await demo.get("/me/notifications")).status).toBe(200);
    expect((await demo.patch("/me/notifications", { kinds: { chat_message: ["push"] } })).status).toBe(403);
    expect((await demo.post("/me/push-subscriptions", subscription(9))).status).toBe(403);
  });
});

describe("browsers with notifications on", () => {
  it("stores a subscription once, and refuses what isn't one", async () => {
    let res = await member.api.post<NotificationsView>("/me/push-subscriptions", subscription(1));
    expect(res.status).toBe(200);
    expect(res.body.channels.push.devices).toBe(1);
    res = await member.api.post<NotificationsView>("/me/push-subscriptions", subscription(1));
    expect(res.body.channels.push.devices).toBe(1);
    expect((await member.api.post("/me/push-subscriptions", { ...subscription(2), endpoint: "http://push.example.test/x" })).status).toBe(400);
    expect((await member.api.post("/me/push-subscriptions", { endpoint: subscription(2).endpoint })).status).toBe(400);
  });

  it("moves a browser to whoever turned notifications on in it last", async () => {
    const other = await signIn(h.app, "Other Person");
    await other.api.post("/me/push-subscriptions", subscription(1));
    expect((await member.api.get<NotificationsView>("/me/notifications")).body.channels.push.devices).toBe(0);
    expect((await other.api.get<NotificationsView>("/me/notifications")).body.channels.push.devices).toBe(1);
    await member.api.post("/me/push-subscriptions", subscription(1));
    expect((await other.api.get<NotificationsView>("/me/notifications")).body.channels.push.devices).toBe(0);
  });

  it("sends a test notification to each browser", async () => {
    await member.api.post("/me/push-subscriptions", subscription(2));
    const before = pushed.length;
    const res = await member.api.post("/me/notifications/test");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ sent: 2, failed: 0, expired: 0 });
    expect(pushed.slice(before).map((p) => p.endpoint).sort()).toEqual([subscription(1).endpoint, subscription(2).endpoint]);
    expect(pushed.at(-1)!.payload).toMatchObject({ kind: "test", url: "/me" });
  });

  it("turns a browser off, and says to turn one on before testing", async () => {
    const off = await h.app.inject({
      method: "DELETE",
      url: "/me/push-subscriptions",
      headers: { authorization: `Bearer ${member.token}` },
      payload: { endpoint: subscription(2).endpoint },
    });
    expect(off.statusCode).toBe(200);
    expect(off.json().channels.push.devices).toBe(1);
    const other = await signIn(h.app, "No Devices");
    const res = await other.api.post("/me/notifications/test");
    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe("Turn on notifications on this device first.");
  });
});

describe("notify.send", () => {
  it("sends by push as the member's settings say, once a day per dedupe key", async () => {
    const before = pushed.length;
    const first = await notifier.send(member.id, notice());
    expect(first).toMatchObject({ status: "sent", sent: { push: 1, telegram: 0, email: 0 } });
    expect(pushed.at(-1)!.payload).toEqual({ kind: "chat_mention", tripId: TRIP, title: "Sam mentioned you", body: "@Rae where should we eat?", url: `/trips/${TRIP}`, tag: "mention:msg-1" });
    expect((await notifier.send(member.id, notice())).status).toBe("duplicate");
    expect((await notifier.send(member.id, notice({ dedupeKey: "mention:msg-2" }))).status).toBe("sent");
    day = "2027-01-11";
    expect((await notifier.send(member.id, notice())).status).toBe("sent");
    expect(pushed.length).toBe(before + 3);
  });

  it("sends nothing for a kind that is off", async () => {
    const res = await notifier.send(member.id, notice({ kind: "agent_change", dedupeKey: "change:1" }));
    expect(res.status).toBe("off");
  });

  it("sends by Telegram to the member's own chat with the bot, and by email", async () => {
    await repos.telegram.link("555", TRIP, member.id, "Rae", "private");
    await repos.telegram.link("-1009", TRIP, member.id, "Group", "group");
    await member.api.patch("/me/notifications", { kinds: { price_drop: ["telegram", "email"] } });
    const res = await notifier.send(member.id, notice({ kind: "price_drop", title: "Fare to Tokyo fell", body: "Now $612, down 18%", dedupeKey: "drop:leg-1" }));
    expect(res).toMatchObject({ status: "sent", sent: { push: 0, telegram: 1, email: 1 } });
    expect(telegramSent.at(-1)).toEqual({ chatId: "555", text: `Fare to Tokyo fell\nNow $612, down 18%\nhttps://gadaboo.example/trips/${TRIP}` });
    expect(emails.at(-1)).toMatchObject({ to: "rae@example.test", subject: "Fare to Tokyo fell" });
    expect(emails.at(-1)!.text).toContain(`https://gadaboo.example/trips/${TRIP}`);
  });

  it("can leave a channel out this time", async () => {
    const res = await notifier.send(member.id, notice({ kind: "price_drop", dedupeKey: "drop:leg-2" }), { skip: ["email"] });
    expect(res.sent).toEqual({ push: 0, telegram: 1, email: 0 });
  });

  it("forgets browsers the push service says are gone", async () => {
    gone.add(subscription(1).endpoint);
    const res = await notifier.send(member.id, notice({ dedupeKey: "mention:gone" }));
    expect(res).toMatchObject({ status: "off", expired: 1 });
    expect((await member.api.get<NotificationsView>("/me/notifications")).body.channels.push.devices).toBe(0);
    // Nothing got through, so the same notice can go once a device is back.
    gone.clear();
    await member.api.post("/me/push-subscriptions", subscription(3));
    expect((await notifier.send(member.id, notice({ dedupeKey: "mention:gone" }))).status).toBe("sent");
  });
});

describe("the daily digest through notify", () => {
  it("goes to the member's browsers when they turn the digest on there, and by email only with the trip's opt-in", async () => {
    const view = (await member.api.get<RouteView>("/routes/route-main")).body;
    await member.api.patch("/me/notifications", { kinds: { digest: ["push", "email"] } });
    const before = pushed.length;
    const deps = { repos, flights: createFlightPrices({ config: h.config, repos }), telegram: null, mailer, publicWebUrl: "https://gadaboo.example", notify: notifier };
    const res = await runReminders(deps, { today: addDays(view.trip.startDate, -30), log });
    expect(res).toMatchObject({ digests: 1, pushSent: 1, emailsSent: 0, failures: 0 });
    const push = pushed.slice(before).find((p) => p.payload.kind === "digest")!;
    expect(push.payload.title).toMatch(/30 days to go/);
    expect(push.payload.url).toBe(`/trips/${TRIP}`);
  });
});
