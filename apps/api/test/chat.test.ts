import type { AssistantThread, ChatMessage, ChatPage, ChatUnread, PushPayload, RouteView, TelegramStatus } from "@gadaboo/contracts";
import { generateVAPIDKeys } from "web-push";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { RoundRequest } from "../src/ai";
import { createScriptedAdapter, type ScriptStep } from "../src/ai/scripted";
import type { PushSender } from "../src/services/notify/push";
import type { TelegramApi } from "../src/services/telegram/api";
import { signIn, startHarness, type Harness } from "./harness";
import { form, jpeg } from "./upload-kit";

/** Feature 7: trip chat, @mentions, @gadaboo in group mode, and "Mirror chat" with Telegram. */

const TRIP = "asia-2027";
const MAIN = "route-main";
const SECRET = "chat-webhook-secret-0123456789";
const BOT = "gadaboo_test_bot";

let steps: ((request: RoundRequest) => ScriptStep)[] = [];
const model = createScriptedAdapter();
model.script("assistant", (request) => (steps.shift() ?? (() => ({ text: "Sure." })))(request));

const vapid = generateVAPIDKeys();
const pushed: PushPayload[] = [];
const pushSender: PushSender = {
  async send(target, payload) {
    pushed.push({ ...(JSON.parse(payload) as PushPayload), tag: `${(JSON.parse(payload) as PushPayload).tag}|${target.endpoint}` });
    return "sent";
  },
};
const subscription = (n: number) => ({
  endpoint: `https://push.example.test/send/chat-${n}`,
  expirationTime: null,
  keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" },
});
const pushesTo = (n: number) => pushed.filter((p) => p.tag.endsWith(`chat-${n}`));

const telegramSent: { chatId: string; text: string }[] = [];
const fakeTelegram: TelegramApi = {
  async sendMessage(chatId, text) {
    telegramSent.push({ chatId, text });
  },
  async setWebhook() {},
};

let h: Harness;
let owner: Awaited<ReturnType<typeof signIn>>;
let editor: Awaited<ReturnType<typeof signIn>>;
let viewer: Awaited<ReturnType<typeof signIn>>;
let outsider: Awaited<ReturnType<typeof signIn>>;

const chatUrl = `/trips/${TRIP}/chat`;
const post = (who: typeof owner, text: string, refs: unknown[] = []) => who.api.post<ChatMessage>(chatUrl, { text, refs });
const page = async (who = owner, query = "") => (await who.api.get<ChatPage>(`${chatUrl}${query}`)).body;
const latest = async (who = owner) => (await page(who)).messages.at(-1)!;
const route = async () => (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body;
const idle = () => h.app.chatAgentIdle?.();
const used = async (who: typeof owner) => (await who.api.get<AssistantThread>(`/trips/${TRIP}/assistant`)).body.usedToday;
const tick = () => new Promise((r) => setTimeout(r, 30));

beforeAll(async () => {
  h = await startHarness({
    modelAdapter: model,
    pushSender,
    telegramApi: fakeTelegram,
    env: {
      CHAT: "on",
      AI_MEMBER_AGENT_TURNS: "12",
      VAPID_PUBLIC_KEY: vapid.publicKey,
      VAPID_PRIVATE_KEY: vapid.privateKey,
      TELEGRAM_BOT_TOKEN: "123456:test-token-not-real-0000",
      TELEGRAM_WEBHOOK_SECRET: SECRET,
      TELEGRAM_BOT_USERNAME: BOT,
    },
  });
  owner = await signIn(h.app, "Chat Owner");
  editor = await signIn(h.app, "Chat Editor");
  viewer = await signIn(h.app, "Vic Viewer");
  outsider = await signIn(h.app, "Chat Outsider");
  await owner.api.post(`/invites/${h.ownerInvite}/accept`);
  for (const [who, role] of [
    [editor, "editor"],
    [viewer, "viewer"],
  ] as const) {
    const invite = await owner.api.post(`/trips/${TRIP}/invites`, { role });
    await who.api.post(`/invites/${invite.body.token}/accept`);
  }
  await viewer.api.post("/me/push-subscriptions", subscription(3));
  await editor.api.post("/me/push-subscriptions", subscription(2));
});

afterAll(async () => {
  await h?.close();
});

beforeEach(() => {
  steps = [];
  pushed.length = 0;
  telegramSent.length = 0;
});

describe("trip chat", () => {
  it("posts, pages, and keeps non-members out", async () => {
    const first = await post(owner, "Who's up for hot pot in Chengdu?");
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ kind: "member", text: "Who's up for hot pot in Chengdu?", author: { name: "Chat Owner" }, deletedAt: null });
    // Viewers can post too.
    expect((await post(viewer, "Me!")).status).toBe(201);
    for (let i = 0; i < 3; i++) await post(editor, `Message ${i}`);

    const two = await page(owner, "?limit=2");
    expect(two.messages.map((m) => m.text)).toEqual(["Message 1", "Message 2"]);
    expect(two.hasMore).toBe(true);
    expect(two.members.map((m) => m.name).sort()).toEqual(["Chat Editor", "Chat Owner", "Vic Viewer"]);
    const older = await page(owner, `?limit=2&before=${two.messages[0]!.id}`);
    expect(older.messages.map((m) => m.text)).toEqual(["Me!", "Message 0"]);

    expect((await outsider.api.get(chatUrl)).status).toBe(404);
    expect((await post(outsider, "hi")).status).toBe(404);
    expect((await post(owner, "   ")).status).toBe(400);
    expect((await post(owner, "x".repeat(2001))).status).toBe(400);
  });

  it("lets authors edit and delete their own messages, and the owner delete any", async () => {
    const mine = (await post(viewer, "Hot pot is too spicy")).body;
    expect((await editor.api.patch(`/messages/${mine.id}`, { text: "nope" })).status).toBe(403);
    const edited = await viewer.api.patch<ChatMessage>(`/messages/${mine.id}`, { text: "Hot pot is perfect" });
    expect(edited.body).toMatchObject({ text: "Hot pot is perfect", editedAt: expect.any(String) });

    expect((await editor.api.del(`/messages/${mine.id}`)).status).toBe(403);
    const gone = await owner.api.del<ChatMessage>(`/messages/${mine.id}`);
    expect(gone.body).toMatchObject({ text: "", deletedAt: expect.any(String) });
    expect((await page()).messages.find((m) => m.id === mine.id)).toMatchObject({ deletedAt: expect.any(String), text: "" });
    expect((await viewer.api.patch(`/messages/${mine.id}`, { text: "again" })).status).toBe(400);

    const editors = (await post(editor, "Mine to delete")).body;
    expect((await editor.api.del(`/messages/${editors.id}`)).status).toBe(200);
  });

  it("keeps #references that are in the trip and drops the rest", async () => {
    const seoul = (await route()).stops.find((s) => s.city.code === "SEL")!;
    const res = await post(owner, "Two nights in #Seoul?", [
      { kind: "stop", id: seoul.id, label: "Seoul" },
      { kind: "stop", id: "stop-nowhere", label: "Nowhere" },
      { kind: "activity", id: "act-teamlab", label: "teamLab Planets" },
    ]);
    expect(res.body.refs.map((r) => r.id)).toEqual([seoul.id, "act-teamlab"]);
  });

  it("counts unread messages until the member reads the chat", async () => {
    await viewer.api.put(`${chatUrl}/read`);
    expect((await viewer.api.get<ChatUnread>(`${chatUrl}/unread`)).body).toEqual({ enabled: true, unread: 0 });
    await post(owner, "One");
    await post(editor, "Two");
    await post(viewer, "My own doesn't count");
    expect((await viewer.api.get<ChatUnread>(`${chatUrl}/unread`)).body.unread).toBe(2);
    const read = await viewer.api.put<{ readUpTo: string; unread: number }>(`${chatUrl}/read`);
    expect(read.body.unread).toBe(0);
    expect((await page(viewer)).readUpTo).toBe(read.body.readUpTo);
  });

  it("notifies @mentioned members, and others only when they asked for every message", async () => {
    await post(owner, "@Vic can you check the trains?");
    await tick();
    expect(pushesTo(3)).toEqual([expect.objectContaining({ kind: "chat_mention", title: "Chat Owner mentioned you in Sample trip: East Asia", url: `/trips/${TRIP}/chat` })]);
    // The editor didn't ask for every message.
    expect(pushesTo(2)).toEqual([]);

    await editor.api.patch("/me/notifications", { kinds: { chat_message: ["push"] } });
    await post(viewer, "Trains look fine");
    await tick();
    expect(pushesTo(2)).toEqual([expect.objectContaining({ kind: "chat_message", title: "Vic Viewer in Sample trip: East Asia" })]);
  });

  it("takes up to 4 photos with a message", async () => {
    const { payload, headers } = form([
      { name: "text", value: "Look at this" },
      { name: "photo", filename: "a.jpg", type: "image/jpeg", data: await jpeg() },
      { name: "photo", filename: "b.jpg", type: "image/jpeg", data: await jpeg() },
    ]);
    const res = await h.app.inject({ method: "POST", url: chatUrl, payload, headers: { ...headers, authorization: `Bearer ${owner.token}` } });
    expect(res.statusCode).toBe(201);
    const message = res.json() as ChatMessage;
    expect(message.attachments).toHaveLength(2);
    expect((await owner.api.get(`/files/${message.attachments[0]!.fileId}`)).status).toBe(200);
  });

  it("shows each new activity comment as a small line", async () => {
    await viewer.api.post("/activities/act-teamlab/comments", { text: "Book early, it sells out" });
    expect(await latest()).toMatchObject({
      kind: "system",
      text: 'commented on teamLab Planets: "Book early, it sells out"',
      author: { name: "Vic Viewer" },
      about: { kind: "comment", activityId: "act-teamlab" },
    });
  });
});

describe("@gadaboo in trip chat", () => {
  it("answers an editor in the chat, reads the chat, changes the plan as them, and counts their budget", async () => {
    const seoul = (await route()).stops.find((s) => s.city.code === "SEL")!;
    let asked: RoundRequest | undefined;
    steps = [
      (request) => {
        asked = request;
        return { calls: [{ name: "change_plan", args: { changes: [{ kind: "set_nights", stopId: seoul.id, nights: seoul.nights + 1 }] } }] };
      },
      () => ({ text: "Added a night in Seoul. Sam wanted food, Alex wanted views: Myeongdong does both." }),
    ];
    const before = await used(editor);
    await post(owner, "Seoul needs more time");
    const question = (await post(editor, "@gadaboo add a night in Seoul")).body;
    await idle();

    const names = asked!.tools.map((f) => f.name);
    expect(names).toContain("change_plan");
    const system = asked!.instructions.join("\n");
    expect(system).toContain("group chat");
    expect(system).toContain("Chat Owner: Seoul needs more time");
    expect(system).not.toContain("@gadaboo add a night");
    const said = [...asked!.transcript].reverse().find((e) => e.role === "member");
    expect(said?.role === "member" ? said.parts.join("") : null).toBe(question.text);

    const answer = await latest();
    expect(answer).toMatchObject({ kind: "agent", streaming: false, askedBy: { name: "Chat Editor" }, error: null });
    expect(answer.text).toContain("Added a night in Seoul");
    expect(answer.changes).toEqual([expect.objectContaining({ via: "chat", status: "applied" })]);
    expect((await route()).stops.find((s) => s.id === seoul.id)!.nights).toBe(seoul.nights + 1);
    // The change shows as the card, not also as a line.
    expect((await page()).messages.filter((m) => m.kind === "system" && m.about?.kind === "change")).toHaveLength(0);
    expect(await used(editor)).toBe(before + 1);
  });

  it("only suggests for a viewer, and an editor applies the suggestion", async () => {
    const seoul = (await route()).stops.find((s) => s.city.code === "SEL")!;
    let asked: RoundRequest | undefined;
    steps = [
      (request) => {
        asked = request;
        return { calls: [{ name: "suggest_to_editors", args: { proposals: [{ kind: "set_nights", stopId: seoul.id, nights: seoul.nights - 1 }] } }] };
      },
      () => ({ text: "I've suggested it for the editors." }),
    ];
    await post(viewer, "@Gadaboo can we cut a night from Seoul?");
    await idle();
    const names = asked!.tools.map((f) => f.name);
    expect(names).not.toContain("change_plan");
    expect(names).not.toContain("propose_changes");
    expect(names).toContain("suggest_to_editors");

    const card = await latest();
    expect(card).toMatchObject({ kind: "agent", askedBy: { name: "Vic Viewer" } });
    expect(card.proposals).toEqual([expect.objectContaining({ status: "open", kind: "set_nights" })]);
    expect((await route()).stops.find((s) => s.id === seoul.id)!.nights).toBe(seoul.nights);

    const proposal = card.proposals[0]!;
    expect((await viewer.api.post(`/messages/${card.id}/proposals/${proposal.id}/apply`)).status).toBe(403);
    const applied = await editor.api.post<{ message: ChatMessage }>(`/messages/${card.id}/proposals/${proposal.id}/apply`);
    expect(applied.status).toBe(200);
    expect(applied.body.message.proposals[0]).toMatchObject({ status: "applied" });
    expect((await route()).stops.find((s) => s.id === seoul.id)!.nights).toBe(seoul.nights - 1);
  });

  it("posts a viewer's suggestions from the private panel for the editors (Ask the editors in chat)", async () => {
    const seoul = (await route()).stops.find((s) => s.city.code === "SEL")!;
    steps = [
      () => ({ calls: [{ name: "suggest_to_editors", args: { proposals: [{ kind: "set_nights", stopId: seoul.id, nights: seoul.nights + 2 }] } }] }),
      () => ({ text: "Written up for the editors." }),
    ];
    expect((await viewer.api.post(`/trips/${TRIP}/assistant`, { message: "Could Seoul get two more nights?" })).status).toBe(200);
    const thread = async () => (await viewer.api.get<AssistantThread>(`/trips/${TRIP}/assistant`)).body;
    const turn = (await thread()).turns.at(-1)!;
    expect(turn.suggestions).toEqual([expect.objectContaining({ kind: "set_nights", status: "open" })]);

    // Editors apply changes themselves.
    expect((await owner.api.post(`${chatUrl}/suggestions`, { proposalIds: [turn.suggestions![0]!.id] })).status).toBe(403);
    const card = await viewer.api.post<ChatMessage>(`${chatUrl}/suggestions`, { proposalIds: [turn.suggestions![0]!.id] });
    expect(card.status).toBe(201);
    expect(card.body).toMatchObject({ kind: "card", author: { name: "Vic Viewer" }, proposals: [expect.objectContaining({ status: "open" })] });
    expect((await thread()).turns.at(-1)!.suggestionsPosted).toBe(card.body.id);
    // Only once.
    expect((await viewer.api.post(`${chatUrl}/suggestions`, { proposalIds: [turn.suggestions![0]!.id] })).status).toBe(404);
  });

  it("puts the agent panel's changes in the chat as a line", async () => {
    const seoul = (await route()).stops.find((s) => s.city.code === "SEL")!;
    steps = [
      () => ({ calls: [{ name: "change_plan", args: { changes: [{ kind: "set_nights", stopId: seoul.id, nights: seoul.nights + 1 }] } }] }),
      () => ({ text: "Done." }),
    ];
    await owner.api.post(`/trips/${TRIP}/assistant`, { message: "add a night in Seoul" });
    await tick();
    expect(await latest()).toMatchObject({ kind: "system", text: expect.stringMatching(/^Gadaboo changed the plan for Chat Owner: /), about: { kind: "change" } });
  });

  it("says so in the chat when the asker's AI turns are used up", async () => {
    const turns = 12;
    // Use the viewer's remaining turns.
    while ((await used(viewer)) < turns) {
      steps = [() => ({ text: "ok" })];
      await viewer.api.post(`/trips/${TRIP}/assistant`, { message: "hi" });
    }
    await post(viewer, "@gadaboo one more?");
    await idle();
    expect(await latest()).toMatchObject({ kind: "agent", error: expect.stringMatching(/.+/), askedBy: { name: "Vic Viewer" } });
  });
});

describe("Mirror chat with a Telegram group", () => {
  let update = 5000;
  const hook = (body: unknown) =>
    h.app.inject({ method: "POST", url: "/telegram/webhook", payload: body as object, headers: { "x-telegram-bot-api-secret-token": SECRET } });
  const groupMessage = (text: string, from = "Riley") => ({
    update_id: ++update,
    message: { message_id: update, chat: { id: -2002, type: "supergroup", title: "Asia crew" }, from: { id: 7, is_bot: false, first_name: from }, text },
  });

  it("is off until an editor turns it on, then goes both ways", async () => {
    const code = (await owner.api.get<TelegramStatus>(`/trips/${TRIP}/telegram`)).body.code!;
    await hook(groupMessage(`/start@${BOT} ${code}`));
    telegramSent.length = 0;

    await post(owner, "Not mirrored yet");
    await tick();
    expect(telegramSent).toEqual([]);
    expect((await owner.api.get<TelegramStatus>(`/trips/${TRIP}/telegram`)).body.chats[0]).toMatchObject({ chatId: "-2002", mirror: false });

    expect((await viewer.api.put(`/trips/${TRIP}/telegram/chats/-2002/mirror`, { on: true })).status).toBe(403);
    expect((await owner.api.put(`/trips/${TRIP}/telegram/chats/-9999/mirror`, { on: true })).status).toBe(404);
    expect((await owner.api.put(`/trips/${TRIP}/telegram/chats/-2002/mirror`, { on: true })).status).toBe(200);
    expect((await owner.api.get<TelegramStatus>(`/trips/${TRIP}/telegram`)).body.chats[0]).toMatchObject({ mirror: true });

    await post(editor, "Dinner at 7?");
    await tick();
    expect(telegramSent).toEqual([{ chatId: "-2002", text: "Chat Editor: Dinner at 7?" }]);

    // Plain talk in the group stays there; a message to the bot comes into trip chat.
    await hook(groupMessage("lol"));
    await hook(groupMessage(`@${BOT} 7 works for me`));
    const back = await latest();
    expect(back).toMatchObject({ kind: "member", text: "7 works for me", telegramName: "Riley", author: null });
    // It isn't sent back to the group it came from.
    expect(telegramSent.filter((s) => s.text.includes("7 works"))).toEqual([]);

    await owner.api.put(`/trips/${TRIP}/telegram/chats/-2002/mirror`, { on: false });
    telegramSent.length = 0;
    await post(editor, "Quiet again");
    await tick();
    expect(telegramSent).toEqual([]);
  });
});

describe("with CHAT off", () => {
  let off: Harness;
  beforeAll(async () => {
    off = await startHarness({ env: { CHAT: "off" } });
  });
  afterAll(async () => {
    await off?.close();
  });

  it("has no chat, and says so to the web", async () => {
    const someone = await signIn(off.app, "No Chat");
    await someone.api.post(`/invites/${off.ownerInvite}/accept`);
    expect((await someone.api.get(chatUrl)).status).toBe(404);
    expect((await someone.api.post(chatUrl, { text: "hi" })).status).toBe(404);
    expect((await someone.api.get<ChatUnread>(`${chatUrl}/unread`)).body).toEqual({ enabled: false, unread: 0 });
    // Comments still work, with no line anywhere.
    expect((await someone.api.post("/activities/act-teamlab/comments", { text: "Nice" })).status).toBe(201);
  });
});
