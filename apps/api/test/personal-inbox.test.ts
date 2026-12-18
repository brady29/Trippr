import type { InboxItem, InboxMessage, InboxResult, LedgerView, Me, RouteView, UserInboxResult, UsernameCheck } from "@gadaboo/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Extracted, InboxReader } from "../src/services/inbox/reader";
import type { Mailer } from "../src/services/reminders/mailer";
import { client, signIn, startHarness, type Harness } from "./harness";

const TRIP = "asia-2027";
const MAIN = "route-main";
const SECRET = "inbound-secret-0123456789";
const DOMAIN = "trips.test.example";

let next: Extracted | Error = { items: [] };
const fakeReader: InboxReader = {
  name: "gemini",
  async read() {
    if (next instanceof Error) throw next;
    return next;
  },
};
const sent: Parameters<Mailer["send"]>[0][] = [];
const mailer: Mailer = {
  async send(message) {
    sent.push(message);
  },
};

let h: Harness;
let owner: Awaited<ReturnType<typeof signIn>>;
/** The made-up seed trip's Beijing stop, which a train from Wuhan arrives at. */
let bjs: RouteView["stops"][number];
let peru: string;

const leg = (number: string, day: string) => ({
  kind: "leg" as const,
  summary: `Train ${number} Wuhan → Beijing West`,
  expense: null,
  stay: null,
  activity: null,
  leg: {
    mode: "hsr" as const,
    status: "booked" as const,
    fromCityCode: "WUH",
    toCityCode: "BJS",
    fromName: "Wuhan",
    toName: "Beijing West",
    fromAirport: null,
    toAirport: null,
    operator: "China Railway",
    number,
    departAt: `${day}T09:00+08:00`,
    arriveAt: `${day}T13:30+08:00`,
    pricePerPersonCad: 120,
    bookingRef: "E1",
    seat: null,
  },
});

/** An aligned SPF pass for `from`, as Postmark writes it. */
const spf = (from: string) => [{ Name: "Received-SPF", Value: `Pass (sender SPF authorized) identity=mailfrom; envelope-from="${from}"; receiver=x` }];

const mail = (over: Record<string, unknown> = {}) => ({
  FromFull: { Email: "owner@example.com", Name: "Mail Owner" },
  ToFull: [{ Email: `mail.owner@${DOMAIN}`, MailboxHash: "" }],
  Subject: "Fwd: Your train",
  TextBody: "Booking confirmed",
  Headers: spf("owner@example.com"),
  ...over,
});
const post = (body: Record<string, unknown>) => client(h.app).post(`/inbound/postmark?secret=${SECRET}`, body);
const tripInbox = async (tripId = TRIP) => (await owner.api.get<InboxResult>(`/trips/${tripId}/inbox`)).body.items;

beforeAll(async () => {
  h = await startHarness({
    inboxReader: fakeReader,
    inboxMailer: mailer,
    env: {
      INBOX_WEBHOOK_SECRET: SECRET,
      INBOX_USER_DOMAIN: DOMAIN,
      INBOX_UNVERIFIED_DAILY_LIMIT: "2",
      INBOX_TRIP_UNVERIFIED_DAILY_LIMIT: "1",
      PUBLIC_WEB_URL: "https://app.test",
    },
  });
  owner = await signIn(h.app, "Mail Owner");
  await owner.api.post(`/invites/${h.ownerInvite}/accept`);
  await owner.api.patch("/me", { email: "owner@example.com" });
  bjs = (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body.stops.find((s) => s.city.code === "BJS")!;
  peru = (await owner.api.post<{ id: string }>("/trips", { name: "Peru 2028", startDate: "2028-03-01" })).body.id;
});

afterAll(async () => {
  await h?.close();
});

describe("usernames", () => {
  it("gives someone an address once they choose a username, and keeps it theirs", async () => {
    expect((await owner.api.get<Me>("/me")).body).toMatchObject({ username: null, inboxAddress: null });
    expect((await owner.api.get<UsernameCheck>("/usernames/postmaster")).body).toMatchObject({ available: false });
    expect((await owner.api.patch("/me", { username: "a" })).status).toBe(400);

    const me = await owner.api.patch<Me>("/me", { username: "Mail.Owner" });
    expect(me.body).toMatchObject({ username: "mail.owner", inboxAddress: `mail.owner@${DOMAIN}` });
    expect((await owner.api.get<UsernameCheck>("/usernames/mail.owner")).body.available).toBe(true);

    const other = await signIn(h.app, "Someone Else");
    expect((await other.api.get<UsernameCheck>("/usernames/MAIL.OWNER")).body).toMatchObject({ available: false });
    expect((await other.api.patch("/me", { username: "mail.owner" })).status).toBe(409);
    expect((await owner.api.get<Me>("/me")).body.username).toBe("mail.owner");
  });
});

describe("mail to your own address", () => {
  it("adds a booking from you to the trip its dates are on, and emails you what it added", async () => {
    next = { items: [leg("G71", bjs.arrive)] };
    expect((await post(mail())).status).toBe(200);
    const [item] = await tripInbox();
    expect(item).toMatchObject({ source: "email", status: "applied", kind: "leg" });
    expect(item!.suggestion).toMatchObject({ kind: "leg", legId: expect.any(String) });
    const route = (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body;
    expect(route.stops.find((s) => s.id === bjs.id)!.legs.some((l) => l.number === "G71")).toBe(true);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: "owner@example.com" });
    expect(sent[0]!.subject).toContain("Added to Sample trip: East Asia");
    expect(sent[0]!.text).toContain("https://app.test/trips/asia-2027/inbox");
    expect(sent[0]!.text).toContain("Undo");
  });

  it("holds mail it can't match until you pick the trip", async () => {
    next = { items: [leg("G73", "2029-01-15")] };
    await post(mail({ Subject: "Train in 2029" }));
    let inbox = (await owner.api.get<UserInboxResult>("/me/inbox")).body;
    expect(inbox.address).toBe(`mail.owner@${DOMAIN}`);
    expect(inbox.trips.map((t) => t.id)).toEqual(expect.arrayContaining([TRIP, peru]));
    const held = inbox.messages[0]!;
    expect(held).toMatchObject({ status: "waiting", subject: "Train in 2029", summaries: ["Train G73 Wuhan → Beijing West"] });
    expect(held.note).toMatch(/aren't on any of your trips/);
    expect(sent.at(-1)!.subject).toBe("Which trip is “Train in 2029” for?");

    const stranger = await signIn(h.app, "Not Them");
    expect((await stranger.api.post(`/me/inbox/${held.id}/assign`, { tripId: TRIP })).status).toBe(404);

    const added = await owner.api.post<InboxItem[]>(`/me/inbox/${held.id}/assign`, { tripId: TRIP });
    expect(added.status).toBe(201);
    expect(added.body[0]).toMatchObject({ kind: "leg", status: "applied" });
    inbox = (await owner.api.get<UserInboxResult>("/me/inbox")).body;
    expect(inbox.messages[0]).toMatchObject({ status: "assigned", tripId: TRIP });
    expect((await owner.api.post(`/me/inbox/${held.id}/assign`, { tripId: TRIP })).status).toBe(400);
  });

  it("lets a +tag pick the trip", async () => {
    next = { items: [{ kind: "activity", summary: "Machu Picchu sunrise", leg: null, stay: null, expense: null, activity: { title: "Machu Picchu sunrise", cityCode: null, url: null, tags: [], costCad: null, note: null } }] };
    await post(mail({ ToFull: [{ Email: `mail.owner+peru@${DOMAIN}`, MailboxHash: "peru" }] }));
    expect((await tripInbox(peru))[0]).toMatchObject({ kind: "activity", summary: "Machu Picchu sunrise" });
  });

  it("keeps mail it can't verify for review, never answers it, and stops reading after the daily limit", async () => {
    const mails = sent.length;
    next = { items: [leg("G75", bjs.arrive)] };
    await post(mail({ Headers: [] }));
    expect((await tripInbox())[0]).toMatchObject({ status: "pending" });

    // Signed by someone else's domain with the owner's address on it: not verified either.
    next = { items: [leg("G77", bjs.arrive)] };
    await post(mail({ Headers: spf("bounce@attacker.example") }));
    expect((await tripInbox())[0]).toMatchObject({ status: "pending" });
    expect(sent.length).toBe(mails);

    // That was two today; the third unverified one isn't read.
    const count = (await tripInbox()).length;
    next = { items: [leg("G79", bjs.arrive)] };
    expect((await post(mail({ FromFull: { Email: "stranger@example.com" } }))).status).toBe(200);
    expect((await tripInbox()).length).toBe(count);
  });

  it("drops mail to a username nobody has", async () => {
    const count = (await tripInbox()).length;
    expect((await post(mail({ ToFull: [{ Email: `nobody.here@${DOMAIN}` }] }))).status).toBe(200);
    expect((await tripInbox()).length).toBe(count);
  });
});

describe("the trip's own address", () => {
  it("gives the trip an address everyone on it can see and send to, and keeps the mail for them to read", async () => {
    const viewer = await signIn(h.app, "Trip Viewer");
    const invite = await owner.api.post(`/trips/${TRIP}/invites`, { role: "viewer" });
    await viewer.api.post(`/invites/${invite.body.token}/accept`);
    await viewer.api.patch("/me", { email: "viewer@example.com" });

    const seen = (await viewer.api.get<InboxResult>(`/trips/${TRIP}/inbox`)).body;
    expect(seen.address).toMatch(new RegExp(`^sample-trip-east-asia-[a-z0-9]{4}@${DOMAIN.replace(/\./g, "\\.")}$`));
    expect((await owner.api.get<InboxResult>(`/trips/${TRIP}/inbox`)).body.address).toBe(seen.address);
    const handle = seen.address!.split("@")[0]!;
    // The name is the trip's now: nobody can take it as a username.
    expect((await owner.api.get<UsernameCheck>(`/usernames/${handle}`)).body.available).toBe(false);
    expect((await owner.api.patch("/me", { username: handle })).status).toBe(409);

    // The owner's verified mail is added straight away, and they hear what was added.
    const mails = sent.length;
    next = { items: [leg("G81", bjs.arrive)] };
    await post(mail({ ToFull: [{ Email: seen.address }], Subject: "Fwd: G81", TextBody: "Your train G81 is booked. Ref E1." }));
    const [added] = await tripInbox();
    expect(added).toMatchObject({ status: "applied", from: "owner@example.com", subject: "Fwd: G81" });
    expect(sent.length).toBe(mails + 1);
    expect(sent.at(-1)).toMatchObject({ to: "owner@example.com" });

    // Everyone on the trip can read the email itself.
    const email = await viewer.api.get<InboxMessage>(`/trips/${TRIP}/inbox/messages/${added!.messageId}`);
    expect(email.body).toMatchObject({ from: "owner@example.com", subject: "Fwd: G81", text: "Your train G81 is booked. Ref E1." });

    // A viewer's verified mail is kept and waits for an editor; they still hear what was found.
    next = { items: [leg("G83", bjs.arrive)] };
    await post(mail({ ToFull: [{ Email: seen.address }], FromFull: { Email: "viewer@example.com" }, Headers: spf("viewer@example.com") }));
    expect((await tripInbox())[0]).toMatchObject({ status: "pending", from: "viewer@example.com", note: "Waiting for an editor to accept it." });
    expect(sent.at(-1)).toMatchObject({ to: "viewer@example.com" });
    // They can't add it themselves, so the email says it waits for an editor.
    expect(sent.at(-1)!.text).toContain("waiting for an editor");
    expect(sent.at(-1)!.text).not.toContain("waiting for you");

    // Mail from people who aren't verified members: one a day is read here, and the first one over leaves a note.
    next = { items: [leg("G85", bjs.arrive)] };
    const stranger = { FromFull: { Email: "hotel@example.org" }, Headers: [] };
    await post(mail({ ToFull: [{ Email: seen.address }], ...stranger }));
    expect((await tripInbox())[0]).toMatchObject({ status: "pending", from: "hotel@example.org" });
    await post(mail({ ToFull: [{ Email: seen.address }], ...stranger }));
    await post(mail({ ToFull: [{ Email: seen.address }], ...stranger }));
    const after = await tripInbox();
    expect(after[0]).toMatchObject({ kind: "unknown", status: "failed", summary: "Some emails weren't read today" });
    expect(after.filter((i) => i.summary === "Some emails weren't read today")).toHaveLength(1);

    // A new address retires the old one: mail to it is dropped.
    const rotated = (await owner.api.post<{ address: string }>(`/trips/${TRIP}/inbox/address`)).body.address;
    expect(rotated).not.toBe(seen.address);
    expect(rotated.endsWith(`@${DOMAIN}`)).toBe(true);
    const count = (await tripInbox()).length;
    await post(mail({ ToFull: [{ Email: seen.address }] }));
    expect((await tripInbox()).length).toBe(count);
    expect((await viewer.api.post(`/trips/${TRIP}/inbox/address`)).status).toBe(403);
  });

  it("never shows the public demo an address, so nobody can mail the shared demo trip", async () => {
    const demo = client(h.app, (await client(h.app).post("/auth/demo")).body.token);
    const inbox = await demo.get<InboxResult>("/trips/demo-trip/inbox");
    expect(inbox.status).toBe(200);
    expect(inbox.body).toMatchObject({ address: null, canEdit: false, canReadMessages: false });
  });

  it("gives one email to every trip whose address it's sent to", async () => {
    const korea = (await owner.api.post<{ id: string }>("/trips", { name: "Korea 2029", startDate: "2029-04-01" })).body.id;
    const japan = (await owner.api.post<{ id: string }>("/trips", { name: "Japan 2029", startDate: "2029-04-10" })).body.id;
    const [a, b] = await Promise.all([korea, japan].map(async (t) => (await owner.api.get<InboxResult>(`/trips/${t}/inbox`)).body.address!));
    next = { items: [{ kind: "activity", summary: "Night market", leg: null, stay: null, expense: null, activity: { title: "Night market", cityCode: null, url: null, tags: [], costCad: null, note: null } }] };
    await post(mail({ ToFull: [{ Email: a }], CcFull: [{ Email: b }, { Email: a }], Subject: "For both trips" }));
    for (const t of [korea, japan]) {
      const items = await tripInbox(t);
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ subject: "For both trips", summary: "Night market" });
    }
  });

  it("gives everyone opening a new trip's inbox at once the same address", async () => {
    const fresh = (await owner.api.post<{ id: string }>("/trips", { name: "Iceland 2029", startDate: "2029-06-01" })).body.id;
    const opened = await Promise.all(Array.from({ length: 5 }, () => owner.api.get<InboxResult>(`/trips/${fresh}/inbox`)));
    const addresses = new Set(opened.map((r) => r.body.address));
    expect(addresses.size).toBe(1);
    expect([...addresses][0]).toMatch(/^iceland-2029-[a-z0-9]{4}@/);
    expect((await owner.api.get<InboxResult>(`/trips/${fresh}/inbox`)).body.address).toBe([...addresses][0]);
  });
});

describe("undo", () => {
  it("takes a leg the inbox added off the stop again", async () => {
    const item = (await tripInbox()).find((i) => i.suggestion?.kind === "leg" && i.suggestion.number === "G71")!;
    const stranger = await signIn(h.app, "Undo Stranger");
    expect((await stranger.api.post(`/inbox/${item.id}/undo`)).status).toBe(404);

    const undone = await owner.api.post<InboxItem>(`/inbox/${item.id}/undo`);
    expect(undone.body).toMatchObject({ status: "undone" });
    expect(undone.body.note).toContain("Taken off the trip by Mail Owner");
    const route = (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body;
    expect(route.stops.find((s) => s.id === bjs.id)!.legs.some((l) => l.number === "G71")).toBe(false);
    expect((await owner.api.post(`/inbox/${item.id}/undo`)).status).toBe(400);
  });

  it("takes a hotel off the stop and an expense off the ledger", async () => {
    next = {
      items: [
        {
          kind: "stay",
          summary: "Undo Hotel",
          leg: null,
          activity: null,
          expense: null,
          stay: { status: "booked", hotelName: "Undo Hotel Beijing", cityCode: "BJS", areaName: null, checkIn: bjs.arrive, checkOut: bjs.depart, rooms: 1, perNightCad: 80, url: null, bookingRef: null },
        },
        {
          kind: "expense",
          summary: "Noodles",
          leg: null,
          stay: null,
          activity: null,
          expense: { title: "Undo noodles", total: 1200, currency: "JPY", date: "2027-05-11", category: "food", note: null },
        },
      ],
    };
    const items = (await owner.api.post<InboxItem[]>(`/trips/${TRIP}/inbox`, { text: "Hotel and dinner" })).body;
    const stay = items.find((i) => i.kind === "stay")!;
    const expense = items.find((i) => i.kind === "expense")!;
    expect(stay).toMatchObject({ status: "applied" });
    expect(expense).toMatchObject({ status: "applied" });

    await owner.api.post(`/inbox/${stay.id}/undo`);
    const route = (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body;
    expect(route.stops.find((s) => s.id === bjs.id)!.stays.some((s) => s.hotel.name === "Undo Hotel Beijing")).toBe(false);

    await owner.api.post(`/inbox/${expense.id}/undo`);
    const ledger = (await owner.api.get<LedgerView>(`/trips/${TRIP}/expenses`)).body;
    expect(ledger.expenses.some((e) => e.title === "Undo noodles")).toBe(false);
  });
});
