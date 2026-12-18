import type { BookingsResult, InboxItem, InboxMessage, InboxResult, LedgerView, LegPrivate, LibraryActivity, RouteView } from "@gadaboo/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inboxRepository } from "../src/repositories/inbox";
import { cypher } from "../src/repositories/queries";
import type { Extracted, InboxReader } from "../src/services/inbox/reader";
import { client, signIn, startHarness, type Harness } from "./harness";

const TRIP = "asia-2027";
const MAIN = "route-main";
const SECRET = "inbound-secret-0123456789";

/** Stands in for Gemini: returns whatever the test queues next, and remembers what it was given. */
let next: Extracted | Error = { items: [] };
let lastRead: Parameters<InboxReader["read"]>[0] | null = null;
const fakeReader: InboxReader = {
  name: "gemini",
  async read(message) {
    lastRead = message;
    if (next instanceof Error) throw next;
    return next;
  },
};

const receipt = (total: number, currency: string, title = "Dinner at Ichiran") => ({
  kind: "expense" as const,
  summary: `${title}, ${total} ${currency}`,
  leg: null,
  stay: null,
  activity: null,
  expense: { title, total, currency, date: "2027-05-11", category: "food" as const, note: "Two bowls each" },
});

let h: Harness;
let owner: Awaited<ReturnType<typeof signIn>>;
let viewer: Awaited<ReturnType<typeof signIn>>;
let wuh: RouteView["stops"][number];

const leg = (over: Partial<NonNullable<Extracted["items"][number]["leg"]>> = {}) => ({
  kind: "leg" as const,
  summary: "Train G89 Changsha South → Wuhan",
  expense: null,
  stay: null,
  activity: null,
  leg: {
    mode: "hsr" as const,
    status: "booked" as const,
    fromCityCode: "CSX",
    toCityCode: "WUH",
    fromName: "Changsha South",
    toName: "Wuhan",
    fromAirport: null,
    toAirport: null,
    operator: "China Railway",
    number: "G89",
    departAt: `${wuh.arrive}T09:00+08:00`,
    arriveAt: `${wuh.arrive}T10:30+08:00`,
    pricePerPersonCad: 120,
    bookingRef: "E99887766",
    seat: "05C",
    ...over,
  },
});

beforeAll(async () => {
  h = await startHarness({
    inboxReader: fakeReader,
    env: { INBOX_WEBHOOK_SECRET: SECRET, INBOX_EMAIL_ADDRESS: "abc123@inbound.postmarkapp.com" },
  });
  owner = await signIn(h.app, "Inbox Owner");
  viewer = await signIn(h.app, "Inbox Viewer");
  await owner.api.post(`/invites/${h.ownerInvite}/accept`);
  const invite = await owner.api.post(`/trips/${TRIP}/invites`, { role: "viewer" });
  await viewer.api.post(`/invites/${invite.body.token}/accept`);
  wuh = (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body.stops.find((s) => s.city.code === "WUH")!;
});

afterAll(async () => {
  await h?.close();
});

describe("trip inbox", () => {
  it("adds a pasted ticket, hotel and idea to the matching stop", async () => {
    next = {
      items: [
        leg(),
        {
          kind: "stay",
          summary: "Inbox Hotel, Wuhan",
          expense: null,
          leg: null,
          activity: null,
          stay: {
            status: "booked",
            hotelName: "Inbox Hotel Wuhan",
            cityCode: "WUH",
            areaName: "Jianghan Road",
            checkIn: wuh.arrive,
            checkOut: wuh.depart,
            rooms: 3,
            perNightCad: 90,
            url: "https://example.com/inbox-hotel",
            bookingRef: "H-555",
          },
        },
        {
          kind: "activity",
          summary: "Yellow Crane Tower at night, Wuhan (from TikTok)",
          expense: null,
          leg: null,
          stay: null,
          activity: {
            title: "Yellow Crane Tower night tour",
            cityCode: "wuh",
            url: "https://www.tiktok.com/@someone/video/123",
            tags: ["History", "not a tag!"],
            costCad: 40,
            note: "Fewer crowds after dark.",
          },
        },
      ],
    };
    const res = await owner.api.post<InboxItem[]>(`/trips/${TRIP}/inbox`, { text: "Your booking is confirmed…" });
    expect(res.status).toBe(201);
    expect(res.body.map((i) => [i.kind, i.status])).toEqual([
      ["leg", "applied"],
      ["stay", "applied"],
      ["activity", "applied"],
    ]);
    expect(res.body[0]!.stopLabel).toBe(`Wuhan (stop ${wuh.order + 1})`);

    const view = (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body;
    const stop = view.stops.find((s) => s.id === wuh.id)!;
    const added = stop.legs.find((l) => l.number === "G89")!;
    expect(added).toMatchObject({ mode: "hsr", status: "booked", priceCad: 120, departAt: `${wuh.arrive}T09:00+08:00` });
    expect((await owner.api.get<LegPrivate>(`/legs/${added.id}/private`)).body).toMatchObject({ bookingRef: "E99887766", seat: "05C" });
    expect(stop.stays.find((s) => s.hotel.name === "Inbox Hotel Wuhan")).toMatchObject({ status: "booked", rooms: 3 });

    const ideas = (await owner.api.get<LibraryActivity[]>(`/cities/WUH/activities?tripId=${TRIP}`)).body;
    const idea = ideas.find((a) => a.title === "Yellow Crane Tower night tour")!;
    expect(idea).toMatchObject({ url: "https://www.tiktok.com/@someone/video/123", costCad: 40 });
    expect(idea.tags).toEqual(["history"]);
    const comments = await owner.api.get<{ text: string }[]>(`/activities/${idea.id}/comments`);
    expect(comments.body.map((c) => c.text)).toContain("From the inbox: Fewer crowds after dark.");

    const booked = (await owner.api.get<BookingsResult>(`/trips/${TRIP}/bookings`)).body;
    expect(booked.booked.some((i) => i.kind === "leg" && i.number === "G89")).toBe(true);
  });

  it("doesn't add the same ticket twice", async () => {
    next = { items: [leg()] };
    const [item] = (await owner.api.post<InboxItem[]>(`/trips/${TRIP}/inbox`, { text: "Forwarded again" })).body;
    expect(item).toMatchObject({ status: "applied" });
    expect(item!.note).toContain("already on");
    const stop = (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body.stops.find((s) => s.id === wuh.id)!;
    expect(stop.legs.filter((l) => l.number === "G89")).toHaveLength(1);
  });

  it("waits for a stop when the place isn't on the route, then adds it where you say", async () => {
    next = { items: [leg({ number: "G651", toCityCode: "SIA", toName: "Xi'an North", departAt: null, arriveAt: null })] };
    const [item] = (await owner.api.post<InboxItem[]>(`/trips/${TRIP}/inbox`, { text: "Train to Xi'an" })).body;
    expect(item).toMatchObject({ status: "pending", stopId: null });
    expect(item!.note).toContain("Xi'an isn't on the current route");

    const accepted = await owner.api.post<InboxItem>(`/inbox/${item!.id}/accept`, { stopId: wuh.id });
    expect(accepted.body).toMatchObject({ status: "applied", stopId: wuh.id });
    const stop = (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body.stops.find((s) => s.id === wuh.id)!;
    expect(stop.legs.some((l) => l.number === "G651")).toBe(true);
  });

  it("records a reader failure and lets you dismiss it", async () => {
    next = new Error("overloaded");
    const [item] = (await owner.api.post<InboxItem[]>(`/trips/${TRIP}/inbox`, { text: "Something", subject: "Hello" })).body;
    expect(item).toMatchObject({ kind: "unknown", status: "failed", summary: "Hello" });
    expect(item!.note).toContain("overloaded");
    expect((await owner.api.post<InboxItem>(`/inbox/${item!.id}/dismiss`)).body.status).toBe("dismissed");
  });

  it("lets everyone on the trip read it and send to it, and only editors add from it", async () => {
    // A viewer sends something: it's kept, and waits for an editor.
    next = { items: [leg({ number: "G97" })] };
    const sent = await viewer.api.post<InboxItem[]>(`/trips/${TRIP}/inbox`, { text: "Train confirmation G97", subject: "Our train" });
    expect(sent.status).toBe(201);
    expect(sent.body[0]).toMatchObject({ status: "pending", note: "Waiting for an editor to accept it." });

    const seen = (await viewer.api.get<InboxResult>(`/trips/${TRIP}/inbox`)).body;
    expect(seen).toMatchObject({ canEdit: false, canReadMessages: true, canSeePrivate: false });
    expect(seen.items[0]!.id).toBe(sent.body[0]!.id);
    const mine = (await owner.api.get<InboxResult>(`/trips/${TRIP}/inbox`)).body;
    expect(mine).toMatchObject({ canEdit: true, canSeePrivate: true });

    // Booking references and seats show to editors only, as on Bookings.
    const refs = (r: InboxResult) => r.items.flatMap((i) => (i.suggestion?.kind === "leg" ? [i.suggestion.bookingRef, i.suggestion.seat] : [])).filter(Boolean);
    expect(refs(mine)).toContain("E99887766");
    expect(refs(seen)).toEqual([]);

    // The message itself, for anyone on the trip to read.
    const meta = seen.messages.find((m) => m.id === sent.body[0]!.messageId)!;
    expect(meta).toMatchObject({ subject: "Our train", source: "paste", attachments: [] });
    const message = await owner.api.get<InboxMessage>(`/trips/${TRIP}/inbox/messages/${meta.id}`);
    expect(message.body.text).toBe("Train confirmation G97");
    expect((await viewer.api.get<InboxMessage>(`/trips/${TRIP}/inbox/messages/${meta.id}`)).body.text).toBe("Train confirmation G97");

    const stranger = await signIn(h.app, "Inbox Stranger");
    expect((await stranger.api.get(`/trips/${TRIP}/inbox`)).status).toBe(404);
    expect((await stranger.api.post(`/trips/${TRIP}/inbox`, { text: "hi" })).status).toBe(404);
    expect((await stranger.api.get(`/trips/${TRIP}/inbox/messages/${meta.id}`)).status).toBe(404);
    expect((await viewer.api.post(`/inbox/${sent.body[0]!.id}/accept`, {})).status).toBe(403);
    expect((await viewer.api.post(`/inbox/${sent.body[0]!.id}/dismiss`)).status).toBe(403);
    expect((await owner.api.post<InboxItem>(`/inbox/${sent.body[0]!.id}/dismiss`)).body.status).toBe("dismissed");
  });

  it("gives the trip an email address and reads mail sent to it", async () => {
    const list = (await owner.api.get<InboxResult>(`/trips/${TRIP}/inbox`)).body;
    expect(list.reader).toBe("gemini");
    expect(list.address).toMatch(/^abc123\+[\w-]+@inbound\.postmarkapp\.com$/);
    const token = list.address!.split("+")[1]!.split("@")[0]!;
    await owner.api.patch("/me", { email: "owner@example.com" });

    const mail = (over: Record<string, unknown> = {}) => ({
      FromFull: { Email: "Owner@Example.com", Name: "Inbox Owner" },
      MailboxHash: token,
      Subject: "Fwd: Your train",
      TextBody: "Booking confirmed",
      Headers: [{ Name: "Received-SPF", Value: 'Pass (sender SPF authorized) identity=mailfrom; envelope-from="owner@example.com"' }],
      ...over,
    });
    const anon = client(h.app);
    expect((await anon.post(`/inbound/postmark?secret=wrong-secret-value-123`, mail())).status).toBe(403);

    next = { items: [leg({ number: "G91", departAt: `${wuh.arrive}T15:00+08:00`, arriveAt: null })] };
    const before = (await owner.api.get<InboxResult>(`/trips/${TRIP}/inbox`)).body.items.length;
    expect((await anon.post(`/inbound/postmark?secret=${SECRET}`, mail())).status).toBe(200);
    let items = (await owner.api.get<InboxResult>(`/trips/${TRIP}/inbox`)).body.items;
    expect(items.length).toBe(before + 1);
    expect(items[0]).toMatchObject({ source: "email", status: "applied", from: "Owner@Example.com" });
    const email = (await viewer.api.get<InboxMessage>(`/trips/${TRIP}/inbox/messages/${items[0]!.messageId}`)).body;
    expect(email).toMatchObject({ source: "email", subject: "Fwd: Your train", text: "Booking confirmed" });

    // Someone who isn't on the trip: kept for an editor to look at, never added on its own.
    next = { items: [leg({ number: "G93" })] };
    await anon.post(`/inbound/postmark?secret=${SECRET}`, mail({ FromFull: { Email: "stranger@example.com" } }));
    items = (await owner.api.get<InboxResult>(`/trips/${TRIP}/inbox`)).body.items;
    expect(items[0]).toMatchObject({ status: "pending" });
    expect(items[0]!.note).toContain("isn't on this trip");

    // A sender whose SPF/DKIM didn't pass is treated the same way.
    next = { items: [leg({ number: "G95" })] };
    await anon.post(`/inbound/postmark?secret=${SECRET}`, mail({ Headers: [] }));
    items = (await owner.api.get<InboxResult>(`/trips/${TRIP}/inbox`)).body.items;
    expect(items[0]).toMatchObject({ status: "pending" });

    // An unknown address is accepted and dropped.
    const count = items.length;
    expect((await anon.post(`/inbound/postmark?secret=${SECRET}`, mail({ MailboxHash: "nope" }))).status).toBe(200);
    expect((await owner.api.get<InboxResult>(`/trips/${TRIP}/inbox`)).body.items.length).toBe(count);

    // A new address retires the old one.
    const rotated = await owner.api.post<{ address: string }>(`/trips/${TRIP}/inbox/address`);
    expect(rotated.body.address).not.toContain(token);
    expect((await viewer.api.post(`/trips/${TRIP}/inbox/address`)).status).toBe(403);
  });
});

describe("kept messages", () => {
  it("keeps only a trip's newest messages; their items stay", async () => {
    const repo = inboxRepository(h.db);
    const trip = (await owner.api.post<{ id: string }>("/trips", { name: "Prune test", startDate: "2029-01-01" })).body.id;
    for (const n of [1, 2, 3, 4]) {
      await repo.createMessage({ id: `msg_prune_${n}`, tripId: trip, source: "paste", from: null, fromName: null, subject: `#${n}`, text: "x", attachments: [] });
      await new Promise((r) => setTimeout(r, 5));
    }
    await h.db.query(cypher("inbox/message-prune", h.db.dialect), { tripId: trip, keep: 2 });
    expect((await repo.messages(trip)).map((m) => m.subject)).toEqual(["#4", "#3"]);
  });
});

describe("receipts in the inbox", () => {
  it("turns a receipt into a shared expense paid by the sender and split between everyone", async () => {
    next = { items: [receipt(6400, "JPY")] };
    const [item] = (await owner.api.post<InboxItem[]>(`/trips/${TRIP}/inbox`, { text: "Receipt from tonight" })).body;
    expect(item).toMatchObject({ kind: "expense", status: "applied", stopId: null });
    expect(item!.note).toMatch(/Added to the expenses: 6,400 JPY paid by Inbox Owner/);
    const ledger = (await owner.api.get<LedgerView>(`/trips/${TRIP}/expenses`)).body;
    const expense = ledger.expenses.find((e) => e.title === "Dinner at Ichiran")!;
    expect(expense).toMatchObject({ amount: 6400, currency: "JPY", paidBy: owner.id, category: "food", date: "2027-05-11" });
    expect(expense.shares.map((s) => s.personId).sort()).toEqual(ledger.people.map((p) => p.id).sort());
    expect(item!.suggestion).toMatchObject({ kind: "expense", expenseId: expense.id });
  });

  it("waits for a person when the currency is one Gadaboo doesn't know", async () => {
    next = { items: [receipt(12, "XAU", "Gold leaf ice cream")] };
    const [item] = (await owner.api.post<InboxItem[]>(`/trips/${TRIP}/inbox`, { text: "Fancy" })).body;
    expect(item).toMatchObject({ kind: "expense", status: "pending" });
    expect(item!.note).toContain("doesn't know the currency XAU");
  });

  it("passes photos sent by email to the reader", async () => {
    const list = (await owner.api.get<InboxResult>(`/trips/${TRIP}/inbox`)).body;
    const token = list.address!.split("+")[1]!.split("@")[0]!;
    next = { items: [receipt(980, "HKD", "Dim sum")] };
    const res = await client(h.app).post(`/inbound/postmark?secret=${SECRET}`, {
      FromFull: { Email: "owner@example.com", Name: "Inbox Owner" },
      MailboxHash: token,
      Subject: "receipt",
      TextBody: "",
      Headers: [{ Name: "Received-SPF", Value: 'Pass (sender SPF authorized) identity=mailfrom; envelope-from="owner@example.com"' }],
      Attachments: [
        { Name: "receipt.jpg", ContentType: "image/jpeg", Content: Buffer.from("fake jpeg").toString("base64"), ContentLength: 9 },
        { Name: "notes.txt", ContentType: "text/plain", Content: "aGk=", ContentLength: 2 },
      ],
    });
    expect(res.status).toBe(200);
    expect(lastRead?.images).toEqual([{ name: "receipt.jpg", mediaType: "image/jpeg", base64: Buffer.from("fake jpeg").toString("base64") }]);
    const items = (await owner.api.get<InboxResult>(`/trips/${TRIP}/inbox`)).body.items;
    const dimSum = items.find((i) => i.summary.startsWith("Dim sum"))!;
    expect(dimSum).toMatchObject({ kind: "expense", status: "applied" });
    // The photo's name is kept with the message (the photo itself isn't).
    const messages = (await owner.api.get<InboxResult>(`/trips/${TRIP}/inbox`)).body.messages;
    expect(messages.find((m) => m.id === dimSum.messageId)).toMatchObject({ subject: "receipt", attachments: ["receipt.jpg"] });
  });
});

describe("trip inbox without Gemini", () => {
  let plain: Harness;
  beforeAll(async () => {
    plain = await startHarness();
  });
  afterAll(async () => {
    await plain?.close();
  });

  it("turns a link into an idea in the city the message names", async () => {
    const me = await signIn(plain.app, "Plain Owner");
    await me.api.post(`/invites/${plain.ownerInvite}/accept`);
    const res = await me.api.post<InboxItem[]>(`/trips/${TRIP}/inbox`, {
      text: "Shibuya Sky in Tokyo looks unreal\nhttps://www.tiktok.com/@traveller/video/42",
    });
    expect(res.status).toBe(201);
    expect(res.body[0]).toMatchObject({ kind: "activity", status: "applied" });
    expect(res.body[0]!.suggestion).toMatchObject({ title: "Shibuya Sky in Tokyo looks unreal", cityCode: "TYO", tags: ["social"] });
    expect((await me.api.get<InboxResult>(`/trips/${TRIP}/inbox`)).body).toMatchObject({ reader: "basic", address: null });

    const note = await me.api.post<InboxItem[]>(`/trips/${TRIP}/inbox`, { text: "Flight AC1 confirmed, ref ABC123" });
    expect(note.body[0]).toMatchObject({ kind: "unknown", status: "pending" });
    expect(note.body[0]!.note).toContain("can only read links for now");
    expect((await client(plain.app).post("/inbound/postmark", {})).status).toBe(404);
  });
});
