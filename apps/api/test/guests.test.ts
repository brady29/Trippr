import type { AuthToken, ClaimResult, ExpenseView, LibraryActivity, Me, TasteView, TripListItem } from "@gadaboo/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRepositories } from "../src/repositories";
import { deleteStaleGuests } from "../src/services/guests/service";
import { client, signIn, startHarness, type Harness } from "./harness";

/** Guests (spec feature 2): starting without an account, what needs one, signing up with everything kept, and cleanup. */

let h: Harness;
let ipCounter = 0;

/** A new guest from its own address (each address may make three a day). */
async function newGuest(app = h.app, ip = `10.0.0.${++ipCounter}`, body: object = {}) {
  const res = await app.inject({ method: "POST", url: "/auth/guest", payload: body, remoteAddress: ip });
  const json = res.json() as AuthToken & { error?: { code: string } };
  return { status: res.statusCode, body: json, token: json.token, id: json.user?.id, api: client(app, json.token) };
}

const silent = { info: () => undefined, warn: () => undefined };

beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h?.close();
});

describe("starting as a guest", () => {
  it("says guests are open and Turnstile isn't checked here", async () => {
    const config = await client(h.app).get("/auth/config");
    expect(config.body).toMatchObject({ guests: true, turnstileSiteKey: null });
  });

  it("makes a guest account with a 30-day token that /me knows is a guest", async () => {
    const g = await newGuest();
    expect(g.status).toBe(200);
    expect(g.id).toMatch(/^guest_/);
    expect(g.body.user).toMatchObject({ name: "Guest", guest: true });
    const me = await g.api.get<Me>("/me");
    expect(me.body).toMatchObject({ id: g.id, guest: true });
    expect(me.body.guestSince).toBeTruthy();
  });

  it("lets three guests start from one address a day", async () => {
    const ip = "10.9.9.9";
    for (let i = 0; i < 3; i++) expect((await newGuest(h.app, ip)).status).toBe(200);
    const fourth = await newGuest(h.app, ip);
    expect(fourth.status).toBe(429);
  });

  it("plans up to two trips, then asks to sign up", async () => {
    const g = await newGuest();
    expect((await g.api.post("/trips", { name: "One", startDate: "2027-08-01" })).status).toBe(201);
    expect((await g.api.post("/trips", { name: "Two", startDate: "2027-09-01" })).status).toBe(201);
    const third = await g.api.post("/trips", { name: "Three", startDate: "2027-10-01" });
    expect(third.status).toBe(403);
    expect(third.body.error.code).toBe("sign_up_needed");
  });

  it("needs an account to invite, join, share a calendar, use the inbox address or Telegram", async () => {
    const g = await newGuest();
    const trip = (await g.api.post<{ id: string }>("/trips", { name: "Solo", startDate: "2027-08-01" })).body.id;
    const blocked = [
      await g.api.post(`/trips/${trip}/invites`, { role: "editor" }),
      await g.api.post(`/invites/${h.ownerInvite}/accept`),
      await g.api.get(`/trips/${trip}/calendar`),
      await g.api.post(`/trips/${trip}/calendar`, {}),
      await g.api.post(`/trips/${trip}/inbox/address`),
      await g.api.post(`/trips/${trip}/telegram/code`),
      await g.api.post(`/routes/${(await g.api.get<{ routes: { id: string }[] }>(`/trips/${trip}`)).body.routes?.[0]?.id ?? "none"}/share`, {}),
    ];
    for (const res of blocked) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("sign_up_needed");
    }
    // Everything else on their own trip works.
    expect((await g.api.get(`/trips/${trip}`)).status).toBe(200);
    expect((await g.api.post("/activities", { tripId: trip, cityCode: "TYO", title: "Ramen crawl" })).status).toBe(201);
    const inbox = await g.api.get(`/trips/${trip}/inbox`);
    expect(inbox.status).toBe(200);
    expect(inbox.body.address).toBeNull();
  });
});

describe("signing up keeps everything", () => {
  it("moves the guest's trips, ideas, votes, comments, expenses, to-dos and taste to the account", async () => {
    const g = await newGuest();
    const trip = (await g.api.post<{ id: string }>("/trips", { name: "Guest trip", startDate: "2027-08-01" })).body.id;
    const idea = (await g.api.post<LibraryActivity>("/activities", { tripId: trip, cityCode: "TYO", title: "Tsukiji breakfast" })).body;
    expect((await g.api.put(`/activities/${idea.id}/vote`, { value: 1 })).status).toBe(200);
    expect((await g.api.post(`/activities/${idea.id}/comments`, { text: "Early start" })).status).toBe(201);
    const expense = await g.api.post<ExpenseView>(`/trips/${trip}/expenses`, {
      title: "Sushi",
      amount: 3000,
      currency: "CAD",
      paidBy: g.id,
      date: "2027-08-02",
      split: { mode: "equal", people: [g.id] },
    });
    expect(expense.status).toBe(201);
    expect((await g.api.post(`/trips/${trip}/todos`, { title: "Book the hotel", scope: "group", assignee: g.id })).status).toBe(201);
    expect((await g.api.put<TasteView>("/me/taste", { tags: ["food"], pace: "packed" })).status).toBe(200);

    // A guest token can't claim, and the body must be a guest token.
    expect((await g.api.post("/auth/claim", { guestToken: g.token })).status).toBe(403);
    const ana = await signIn(h.app, "Claiming Ana");
    expect((await ana.api.post("/auth/claim", { guestToken: ana.token })).status).toBe(400);

    const claimed = await ana.api.post<ClaimResult>("/auth/claim", { guestToken: g.token });
    expect(claimed.status).toBe(200);
    expect(claimed.body).toMatchObject({ trips: [trip], votes: 1, comments: 1, expenses: 1, taste: true });

    const trips = (await ana.api.get<TripListItem[]>("/trips")).body;
    expect(trips.find((t) => t.id === trip)).toMatchObject({ role: "owner" });
    const library = (await ana.api.get<LibraryActivity[]>(`/cities/TYO/activities?tripId=${trip}`)).body;
    expect(library.find((a) => a.id === idea.id)).toMatchObject({ myVote: 1 });
    const expenses = (await ana.api.get<{ expenses: ExpenseView[] }>(`/trips/${trip}/expenses`)).body;
    const sushi = (Array.isArray(expenses) ? expenses : expenses.expenses).find((e: ExpenseView) => e.title === "Sushi")!;
    expect(sushi.paidBy).toBe(ana.id);
    expect(sushi.shares).toEqual([{ personId: ana.id, cents: 3000 }]);
    const todos = (await ana.api.get<{ title: string; assignee: string | null }[]>(`/trips/${trip}/todos`)).body;
    expect(JSON.stringify(todos)).toContain(ana.id);
    expect(JSON.stringify(todos)).not.toContain(g.id!);
    expect((await ana.api.get<TasteView>("/me/taste")).body.taste).toMatchObject({ tags: ["food"], pace: "packed" });

    // The guest is gone, and nothing points at it any more.
    const left = await h.db.query<{ n: number }>("MATCH (n) WHERE n.id = $id OR n.createdBy = $id OR n.paidBy = $id RETURN count(n) AS n", { id: g.id });
    expect(Number(left[0]!.n)).toBe(0);
  });
});

describe("cleanup", () => {
  it("deletes guests not seen for 30 days with the trips only they were on", async () => {
    const old = await newGuest();
    const oldTrip = (await old.api.post<{ id: string }>("/trips", { name: "Forgotten", startDate: "2027-08-01" })).body.id;
    const fresh = await newGuest();
    await fresh.api.post("/trips", { name: "Fresh", startDate: "2027-08-01" });
    const longAgo = new Date(Date.now() - 40 * 86_400_000).toISOString();
    await h.db.query("MATCH (u:User {id: $id}) SET u.lastSeenAt = $at", { id: old.id, at: longAgo });

    const repos = createRepositories(h.db);
    expect(await deleteStaleGuests(repos, new Date(), silent, { dryRun: true })).toBe(0);
    expect(await deleteStaleGuests(repos, new Date(), silent)).toBeGreaterThanOrEqual(1);
    const count = async (q: string, params: Record<string, unknown>) => Number((await h.db.query<{ n: number }>(q, params))[0]!.n);
    expect(await count("MATCH (u:User {id: $id}) RETURN count(u) AS n", { id: old.id })).toBe(0);
    expect(await count("MATCH (t:Trip {id: $id}) RETURN count(t) AS n", { id: oldTrip })).toBe(0);
    expect(await count("MATCH (u:User {id: $id}) RETURN count(u) AS n", { id: fresh.id })).toBe(1);
  });
});

describe("with Turnstile", () => {
  let t: Harness;
  const checked: string[] = [];
  beforeAll(async () => {
    t = await startHarness({
      env: { TURNSTILE_SITE_KEY: "site-key", TURNSTILE_SECRET: "turnstile-test-secret", NODE_ENV: "test" },
      turnstileFetch: (async (_url: string, init: RequestInit) => {
        const body = new URLSearchParams(String(init.body));
        checked.push(body.get("response") ?? "");
        return new Response(JSON.stringify({ success: body.get("response") === "pass" }), { status: 200 });
      }) as unknown as typeof fetch,
    });
  });
  afterAll(async () => {
    await t?.close();
  });

  it("asks Cloudflare about the token and refuses a guest without a good one", async () => {
    expect((await client(t.app).get("/auth/config")).body.turnstileSiteKey).toBe("site-key");
    expect((await newGuest(t.app, "10.1.0.1")).status).toBe(403);
    expect((await newGuest(t.app, "10.1.0.1", { turnstileToken: "fail" })).status).toBe(403);
    expect((await newGuest(t.app, "10.1.0.1", { turnstileToken: "pass" })).status).toBe(200);
    expect(checked).toEqual(["fail", "pass"]);
  });
});
