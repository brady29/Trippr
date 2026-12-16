import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { CompareResult, LibraryActivity, PathResult, RouteView, StopLibrary, TripDetail } from "@gadaboo/contracts";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { loadConfig } from "../src/config";
import { createGraphClient } from "../src/db";
import { client, SEED_DIR, signIn, startHarness, startInstance, type Harness } from "./harness";

let h: Harness;
let owner: Awaited<ReturnType<typeof signIn>>;
let editor: Awaited<ReturnType<typeof signIn>>;
let viewer: Awaited<ReturnType<typeof signIn>>;
let stranger: Awaited<ReturnType<typeof signIn>>;

const MAIN = "route-main";
const SHANGHAI = "route-with-shanghai";
const TRIP = "asia-2027";
const DEMO_TRIP = "demo-trip";
const DEMO_MAIN = "demo-route-main";

beforeAll(async () => {
  h = await startHarness();
  owner = await signIn(h.app, "Trip Owner");
  editor = await signIn(h.app, "Editor Friend");
  viewer = await signIn(h.app, "Viewer Friend");
  stranger = await signIn(h.app, "Stranger");
});

afterAll(async () => {
  await h?.close();
});

describe("health and errors", () => {
  it("reports the database as up", async () => {
    const res = await client(h.app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, db: "up" });
  });

  it("uses one error shape", async () => {
    const res = await client(h.app).get("/trips");
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: { code: "unauthorized", message: expect.any(String) } });
    const missing = await owner.api.get("/nope");
    expect(missing.body.error.code).toBe("not_found");
  });

  it("rejects invalid bodies with 400", async () => {
    const res = await owner.api.post("/trips", { name: "", startDate: "2027-02-30" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("bad_request");
  });

  it("drafts a first route around must-dos and checks the latest return", async () => {
    const res = await owner.api.post<{ id: string; routeId: string; missed: { title: string }[] }>("/trips", {
      name: "Festival run",
      startDate: "2027-07-01",
      latestReturn: "2027-07-12",
      travellers: 3,
      mustDos: [
        { cityCode: "HKG", title: "Dragon boats", from: "2027-07-08", to: "2027-07-08" },
        { cityCode: "TYO", title: "Fireworks", from: "2027-07-03", to: "2027-07-03" },
        { cityCode: "TYO", title: "Too late", from: "2027-08-03", to: "2027-08-03" },
      ],
    });
    expect(res.status).toBe(201);
    expect(res.body.missed.map((m) => m.title)).toEqual(["Too late"]);
    let route = (await owner.api.get<RouteView>(`/routes/${res.body.routeId}`)).body;
    expect(route.stops.map((s) => [s.city.code, s.nights])).toEqual([
      ["TYO", 6],
      ["HKG", 5],
    ]);
    expect(route.stops[0]!.planned.map((p) => p.title)).toEqual(["Fireworks"]);
    // On its day: Tokyo from Jul 1, so Jul 3 is day 3; Hong Kong from Jul 7, so Jul 8 is day 2.
    expect(route.stops[0]!.planned[0]!.day).toBe(3);
    expect(route.stops[1]!.planned[0]!.day).toBe(2);
    // Tokyo to Hong Kong is too far for a train.
    expect(route.stops[1]!.arriveMode).toBe("flight");
    expect(route.trip).toMatchObject({ latestReturn: "2027-07-12", travellers: 3 });
    expect(route.checks.returnDate).toBe("2027-07-12");
    expect(route.checks.checks.some((c) => c.kind === "return-window")).toBe(false);

    expect((await owner.api.patch(`/trips/${res.body.id}`, { budgetPerPerson: 2500 })).status).toBe(200);
    expect((await owner.api.get<RouteView>(`/routes/${res.body.routeId}`)).body.trip.budgetPerPerson).toBe(2500);
    expect((await owner.api.patch(`/trips/${res.body.id}`, { budgetPerPerson: -5 })).status).toBe(400);
    expect((await owner.api.patch(`/trips/${res.body.id}`, { latestReturn: "2027-07-10" })).status).toBe(200);
    route = (await owner.api.get<RouteView>(`/routes/${res.body.routeId}`)).body;
    expect(route.checks.checks.find((c) => c.kind === "return-window")).toMatchObject({ level: "error" });

    expect((await owner.api.post("/trips", { name: "Bad", startDate: "2027-07-01", mustDos: [{ cityCode: "ZZZ", title: "x", from: "2027-07-02", to: "2027-07-02" }] })).status).toBe(400);
    expect((await owner.api.post("/trips", { name: "Bad", startDate: "2027-07-10", latestReturn: "2027-07-01" })).status).toBe(400);
  });

  it("lets an owner put a trip away and bring it back, without losing any of it", async () => {
    type Listed = { id: string; archivedAt?: string | null };
    const made = await owner.api.post<{ id: string; routeId: string }>("/trips", { name: "A trial run", startDate: "2027-09-01" });
    expect(made.status).toBe(201);
    const id = made.body.id;
    const listed = async () => (await owner.api.get<Listed[]>("/trips")).body.find((t) => t.id === id);
    expect((await listed())?.archivedAt ?? null).toBeNull();

    // Only an owner can; a stranger can't even see it.
    expect((await stranger.api.patch(`/trips/${id}`, { archived: true })).status).toBe(404);
    expect((await owner.api.patch(`/trips/${id}`, { archived: "yes" })).status).toBe(400);
    const away = await owner.api.patch<Listed>(`/trips/${id}`, { archived: true });
    expect(away.status).toBe(200);
    expect(away.body.archivedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    // It is still listed (marked, for the screen to tuck away), still opens, and its route is untouched.
    expect((await listed())?.archivedAt).toBe(away.body.archivedAt);
    expect((await owner.api.get(`/trips/${id}`)).status).toBe(200);
    expect((await owner.api.get<RouteView>(`/routes/${made.body.routeId}`)).body.trip.archivedAt).toBe(away.body.archivedAt);
    // Another change leaves it archived; bringing it back clears the mark.
    await owner.api.patch(`/trips/${id}`, { travellers: 2 });
    expect((await listed())?.archivedAt).toBe(away.body.archivedAt);
    const back = await owner.api.patch<Listed>(`/trips/${id}`, { archived: false });
    expect(back.body.archivedAt ?? null).toBeNull();
    expect((await listed())?.archivedAt ?? null).toBeNull();
  });

  it("lets an owner delete a trip with everything in it, and leaves other trips alone", async () => {
    const count = async (query: string, params: Record<string, unknown>) =>
      Number((await h.db.query<{ n: number }>(query, params))[0]?.n ?? 0);
    const seedRoutes = await count("MATCH (:Trip {id: $id})-[:HAS_ROUTE]->(r:Route) RETURN count(r) AS n", { id: TRIP });
    const made = await owner.api.post<{ id: string; routeId: string }>("/trips", {
      name: "Doomed trip",
      startDate: "2027-10-01",
      mustDos: [{ cityCode: "TYO", title: "Doomed fireworks", from: "2027-10-03", to: "2027-10-03" }],
    });
    expect(made.status).toBe(201);
    const id = made.body.id;
    // Something in every corner of it: a route with a stop and a planned idea, a comment, an area with a hotel, an invite.
    const ideas = await count("MATCH (a:Activity)-[:FOR]->(:Trip {id: $id}) RETURN count(a) AS n", { id });
    expect(ideas).toBe(1);
    const [idea] = await h.db.query<{ id: string }>("MATCH (a:Activity)-[:FOR]->(:Trip {id: $id}) RETURN a.id AS id", { id });
    expect((await owner.api.post(`/activities/${idea!.id}/comments`, { text: "Can't wait" })).status).toBe(201);
    const area = await owner.api.post<{ id: string }>("/areas", { tripId: id, cityCode: "TYO", name: "Doomed area" });
    expect(area.status).toBe(201);
    const hotel = await owner.api.post<{ id: string }>("/hotels", { tripId: id, areaId: area.body.id, name: "Doomed hotel", priceCadPerNight: 90 });
    expect(hotel.status).toBe(201);
    expect((await owner.api.post(`/trips/${id}/invites`, { role: "editor", expiresInDays: 7 })).status).toBe(201);
    // A catalogue place loaded into this trip and the seeded one: it stays for the seeded trip. Removed however the
    // test ends, so a failure here never leaves it on the seeded trip for the tests after.
    onTestFinished(() => h.db.query("MATCH (p:Activity {id: 'act_shared_doomed'}) DETACH DELETE p", {}).then(() => undefined));
    await h.db.query(
      "MATCH (a:Trip {id: $id}), (b:Trip {id: $other}) CREATE (p:Activity {id: 'act_shared_doomed', title: 'Shared place', catalogue: true})-[:FOR]->(a) CREATE (p)-[:FOR]->(b)",
      { id, other: TRIP },
    );

    // Only an owner can, and a stranger can't even see it.
    expect((await stranger.api.del(`/trips/${id}`)).status).toBe(404);
    expect((await owner.api.del(`/trips/${id}`)).status).toBe(204);

    expect((await owner.api.get(`/trips/${id}`)).status).toBe(404);
    expect((await owner.api.get<{ id: string }[]>("/trips")).body.some((t) => t.id === id)).toBe(false);
    expect((await owner.api.get(`/routes/${made.body.routeId}`)).status).toBe(404);
    expect((await owner.api.del(`/trips/${id}`)).status).toBe(404);
    // Nothing of it is left in the graph.
    expect(await count("MATCH (t:Trip {id: $id}) RETURN count(t) AS n", { id })).toBe(0);
    expect(await count("MATCH (r:Route {id: $id}) RETURN count(r) AS n", { id: made.body.routeId })).toBe(0);
    expect(await count("MATCH (n) WHERE n.id IN $ids RETURN count(n) AS n", { ids: [idea!.id, area.body.id, hotel.body.id] })).toBe(0);
    expect(await count("MATCH (c:Comment {text: $text}) RETURN count(c) AS n", { text: "Can't wait" })).toBe(0);
    expect(await count("MATCH (i:Invite {tripId: $id}) RETURN count(i) AS n", { id })).toBe(0);
    expect(await count("MATCH (s:Stop) OPTIONAL MATCH (r:Route)-[:HAS_STOP]->(s) WITH s, count(r) AS routes WHERE routes = 0 RETURN count(s) AS n", {})).toBe(0);
    // The shared place stays for the seeded trip, unmarked.
    expect(await count("MATCH (p:Activity {id: 'act_shared_doomed'})-[:FOR]->(:Trip {id: $id}) WHERE p.deletingAt IS NULL RETURN count(p) AS n", { id: TRIP })).toBe(1);
    // The seeded trip is untouched.
    expect(await count("MATCH (:Trip {id: $id})-[:HAS_ROUTE]->(r:Route) RETURN count(r) AS n", { id: TRIP })).toBe(seedRoutes);
  });

  // FalkorDB only: Neo4j has no per-graph keys, and dropAll() there would wipe the shared test database.
  it.skipIf(process.env.DB_DIALECT === "neo4j")("pings a brand-new, empty database (regression: read-only queries fail on a missing FalkorDB graph)", async () => {
    const config = loadConfig({
      ...process.env,
      FALKORDB_GRAPH: `gadaboo_empty_${Date.now()}`,
      APP_JWT_SECRET: "test-secret-test-secret-test-secret-123",
    });
    const fresh = await createGraphClient(config);
    try {
      expect(await fresh.ping()).toBe(true);
    } finally {
      await fresh.dropAll().catch(() => {});
      await fresh.close();
    }
  });

  it("rejects forged tokens", async () => {
    const res = await client(h.app, `${owner.token.slice(0, -4)}abcd`).get("/trips");
    expect(res.status).toBe(401);
  });
});

describe("seed", () => {
  it("loads both real routes, the reference data and an owner invite", () => {
    const seedFile = (f: string) => JSON.parse(readFileSync(join(SEED_DIR, f), "utf8"));
    expect(h.seed.routesSeeded.slice(0, 2)).toEqual([MAIN, SHANGHAI]);
    expect(h.seed.routesSeeded).toHaveLength(seedFile("trip.json").routes.length);
    expect(h.seed.counts).toMatchObject({ countries: seedFile("countries.json").length, activities: seedFile("activities.json").length });
    expect(h.seed.ownerInvite?.token).toBe(h.ownerInvite);
  });

  it("stores one LINK edge per direction with the right mode (regression: FalkorDB < 4.22 shuffled MERGE properties)", async () => {
    const rows = await h.db.query<{ to: string; mode: string; minutes: number }>(
      "MATCH (:City {code: 'CKG'})-[l:LINK]->(b:City) WHERE b.code IN ['CAN', 'CTU', 'SIA'] RETURN b.code AS to, l.mode AS mode, l.minutes AS minutes ORDER BY to, mode",
    );
    expect(rows).toEqual([
      { to: "CAN", mode: "flight", minutes: 135 },
      { to: "CAN", mode: "hsr", minutes: 345 },
      { to: "CTU", mode: "hsr", minutes: 65 },
      { to: "SIA", mode: "hsr", minutes: 280 },
    ]);
  });
});

describe("invites and roles", () => {
  it("hides the trip from non-members", async () => {
    expect((await stranger.api.get(`/trips/${TRIP}`)).status).toBe(404);
    expect((await stranger.api.get(`/routes/${MAIN}`)).status).toBe(404);
  });

  it("lets the first user claim ownership with the seeded owner invite (single use)", async () => {
    const preview = await client(h.app).get(`/invites/${h.ownerInvite}`);
    expect(preview.body).toMatchObject({ role: "owner", expired: false, trip: { name: "Sample trip: East Asia" } });
    const res = await owner.api.post(`/invites/${h.ownerInvite}/accept`);
    expect(res.body).toEqual({ tripId: TRIP, role: "owner" });
    expect((await stranger.api.post(`/invites/${h.ownerInvite}/accept`)).status).toBe(404);
  });

  it("creates editor and viewer invite links (owner only)", async () => {
    expect((await editor.api.post(`/trips/${TRIP}/invites`, { role: "editor" })).status).toBe(404);
    const editorInvite = await owner.api.post(`/trips/${TRIP}/invites`, { role: "editor" });
    expect(editorInvite.status).toBe(201);
    expect(editorInvite.body.url).toContain(`/invite/${editorInvite.body.token}`);
    expect((await editor.api.post(`/invites/${editorInvite.body.token}/accept`)).body.role).toBe("editor");

    const viewerInvite = await owner.api.post(`/trips/${TRIP}/invites`, { role: "viewer" });
    expect((await viewer.api.post(`/invites/${viewerInvite.body.token}/accept`)).body.role).toBe("viewer");
    // Accepting a lower-role invite never downgrades.
    expect((await editor.api.post(`/invites/${viewerInvite.body.token}/accept`)).body.role).toBe("editor");
  });

  it("lists the trip with members and route summaries", async () => {
    const res = await viewer.api.get<TripDetail>(`/trips/${TRIP}`);
    expect(res.status).toBe(200);
    expect(res.body.role).toBe("viewer");
    expect(res.body.members.map((m) => m.role).sort()).toEqual(["editor", "owner", "viewer"]);
    const real = res.body.routes.filter((r) => r.id === MAIN || r.id === SHANGHAI);
    expect(real.map((r) => [r.name, r.totalNights, r.returnDate, r.isCurrent])).toEqual([
      ["Main", 39, "2027-10-22", true],
      ["With Shanghai", 32, "2027-10-15", false],
    ]);
    expect(res.body.routes[0]!.id).toBe(MAIN);
    expect(res.body.routes.filter((r) => r.isCurrent)).toHaveLength(1);
    expect(real[0]!.checksLevel).toBe("warn");
  });

  it("lets the owner change roles and remove members, members leave, and keeps one owner", async () => {
    const extra = await signIn(h.app, "Short Stay Friend");
    const invite = await owner.api.post(`/trips/${TRIP}/invites`, { role: "viewer" });
    await extra.api.post(`/invites/${invite.body.token}/accept`);

    const promoted = await owner.api.put(`/trips/${TRIP}/members/${extra.id}`, { role: "editor" });
    expect(promoted.body.find((m: { id: string }) => m.id === extra.id).role).toBe("editor");
    // Only the owner removes others.
    expect((await editor.api.del(`/trips/${TRIP}/members/${extra.id}`)).status).toBe(403);
    const removed = await owner.api.del(`/trips/${TRIP}/members/${extra.id}`);
    expect(removed.body.map((m: { id: string }) => m.id)).not.toContain(extra.id);
    expect((await extra.api.get(`/trips/${TRIP}`)).status).toBe(404);

    // Anyone can leave; the last owner cannot.
    await extra.api.post(`/invites/${invite.body.token}/accept`);
    expect((await extra.api.del(`/trips/${TRIP}/members/${extra.id}`)).status).toBe(200);
    const last = await owner.api.del(`/trips/${TRIP}/members/${owner.id}`);
    expect(last.status).toBe(400);
    expect(last.body.error.message).toMatch(/needs an owner/);
  });

  it("stops viewers from editing", async () => {
    const res = await viewer.api.patch(`/routes/${MAIN}`, { name: "Hacked", version: 0 });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("forbidden");
  });

  it("gives the demo account read-only access to the made-up sample trip, and nothing else", async () => {
    expect(h.seed.demo).toEqual({ tripId: DEMO_TRIP, tripCreated: true });
    const demo = await client(h.app).post("/auth/demo");
    const api = client(h.app, demo.body.token);
    const route = await api.get<RouteView>(`/routes/${DEMO_MAIN}`);
    expect(route.status).toBe(200);
    expect(route.body.stops.map((s) => s.city.code)).toEqual(["OSA", "UKY", "HIJ", "FUK", "PUS", "SEL"]);
    const vote = await api.put("/activities/demo-act-dotonbori/vote", { value: 1 });
    expect(vote.status).toBe(403);
    expect(vote.body.error.message).toMatch(/read-only/);
    // The group's own trip is out of reach.
    expect((await api.get(`/trips/${TRIP}`)).status).toBe(404);
    expect((await api.get(`/routes/${MAIN}`)).status).toBe(404);
  });

  it("lists only the sample trip for the demo, and keeps it out of everyone else's list", async () => {
    const demo = client(h.app, (await client(h.app).post("/auth/demo")).body.token);
    const mine = (await demo.get<{ id: string; demo?: boolean }[]>("/trips")).body;
    expect(mine.map((t) => [t.id, t.demo])).toEqual([[DEMO_TRIP, true]]);
    const forOwner = (await owner.api.get<{ id: string; demo?: boolean }[]>("/trips")).body;
    expect(forOwner.map((t) => t.id)).not.toContain(DEMO_TRIP);
    expect(forOwner.every((t) => !t.demo)).toBe(true);
    expect((await owner.api.get(`/trips/${DEMO_TRIP}`)).status).toBe(404);
  });

  it("takes the demo account off any other trip it was once on", async () => {
    // Before the sample trip, the demo opened the group's real trip; a database from then still says so.
    await h.db.query("MATCH (u:User {id: 'demo_viewer'}), (t:Trip {id: $trip}) MERGE (u)-[m:MEMBER_OF]->(t) SET m.role = 'viewer'", { trip: TRIP });
    const demo = client(h.app, (await client(h.app).post("/auth/demo")).body.token);
    expect((await demo.get(`/trips/${TRIP}`)).status).toBe(404);
    expect((await demo.get(`/trips/${DEMO_TRIP}`)).status).toBe(200);
  });

  it("shows the demo visitor invented people, by first name only, and keeps it out of the group", async () => {
    const demo = await client(h.app).post("/auth/demo");
    const api = client(h.app, demo.body.token);
    const forDemo = await api.get<TripDetail>(`/trips/${DEMO_TRIP}`);
    expect(forDemo.status).toBe(200);
    expect(forDemo.body.role).toBe("viewer");
    expect(forDemo.body.trip.name).toBe("Sample trip: Japan and Korea");
    expect(forDemo.body.members.map((m) => m.name).sort()).toEqual(["Ava L.", "Jonah M.", "Priya R.", "Theo M."]);
    expect(forDemo.body.members.map((m) => m.id)).not.toContain("demo_viewer");
    const ledger = (await api.get<{ people: { id: string; name: string }[] }>(`/trips/${DEMO_TRIP}/expenses`)).body;
    expect(ledger.people.map((p) => p.id)).not.toContain("demo_viewer");
    expect(ledger.people.map((p) => p.name)).toContain("Ava L.");
    const todos = (await api.get<{ members: { id: string }[] }>(`/trips/${DEMO_TRIP}/todos`)).body;
    expect(todos.members.map((m) => m.id)).not.toContain("demo_viewer");
    // The real group never sees the visitor either.
    const forOwner = (await owner.api.get<TripDetail>(`/trips/${TRIP}`)).body;
    expect(forOwner.members.map((m) => m.id)).not.toContain("demo_viewer");
  });

  it("is off when DEMO_TRIP_ID names a real trip instead of the sample", async () => {
    // Another app on this harness's database, not a second harness: on Neo4j that would drop the one shared database.
    const other = await startInstance(h, { config: { DEMO_TRIP_ID: TRIP } });
    try {
      expect((await client(other.app).post("/auth/demo")).status).toBe(404);
    } finally {
      await other.close();
    }
    // The rest of this file still has the seeded trip (regression: a nested harness wiped it on Neo4j).
    expect((await owner.api.get(`/routes/${MAIN}`)).status).toBe(200);
  });
});

describe("route editor", () => {
  it("loads the Main route with computed dates and checks", async () => {
    const res = await owner.api.get<RouteView>(`/routes/${MAIN}`);
    const view = res.body;
    expect(view.stops.map((s) => s.city.code)).toEqual(
      ["SEL", "PUS", "TPE", "HKG", "SZX", "CAN", "CSX", "WUH", "BJS", "BKK", "CNX"],
    );
    expect(view.stops[0]).toMatchObject({ arrive: "2027-09-13", depart: "2027-09-17", arriveMode: "flight" });
    expect(view.checks).toMatchObject({ totalNights: 39, returnDate: "2027-10-22", level: "warn" });
    // Shenzhen to Beijing is one China entry: 17 nights, 18 days. Hong Kong before it is not China.
    const china = view.checks.visa.find((v) => v.countryIso === "CN")!;
    expect(china.entries).toEqual([
      expect.objectContaining({ days: 18, arrive: "2027-09-27", depart: "2027-10-14", overLimit: false }),
    ]);
    // The warning: China's visa-free policy has an end date before the trip.
    expect(view.checks.checks.find((c) => c.id === "visa-policy-CN-1")).toMatchObject({ level: "warn" });
    // Nothing planned on Main has a fixed date (the Sunday market on With Shanghai is checked under "trips").
    expect(view.checks.events).toEqual([]);
    expect(view.stops[0]!.planned.map((p) => p.id).sort()).toEqual(["act-sel-bukhansan", "act-sel-gyeongbokgung"]);
  });

  it("reorders stops, recomputes dates, and bumps the version", async () => {
    const before = (await editor.api.get<RouteView>(`/routes/${MAIN}`)).body;
    const ids = before.stops.map((s) => s.id);
    // Wuhan moves from the middle of the China stretch to its start, right after Hong Kong.
    const wuh = ids[7]!;
    const moved = [...ids.slice(0, 4), wuh, ...ids.slice(4).filter((id) => id !== wuh)];
    const res = await editor.api.put<RouteView>(`/routes/${MAIN}/order`, { stopIds: moved, version: before.route.version });
    expect(res.status).toBe(200);
    expect(res.body.route.version).toBe(before.route.version + 1);
    expect(res.body.stops[4]).toMatchObject({ city: { code: "WUH" }, arrive: "2027-09-27", depart: "2027-09-30" });
    expect(res.body.stops[5]).toMatchObject({ city: { code: "SZX" }, arrive: "2027-09-30", depart: "2027-10-03" });
    // Still one China entry: Wuhan now sits with Shenzhen, Guangzhou, Changsha and Beijing.
    const china = res.body.checks.visa.find((v) => v.countryIso === "CN")!;
    expect(china.entries).toEqual([expect.objectContaining({ days: 18, arrive: "2027-09-27", depart: "2027-10-14" })]);
  });

  it("returns 409 when two friends edit at once", async () => {
    const current = (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body;
    const stale = current.route.version - 1;
    const res = await owner.api.put(`/routes/${MAIN}/order`, {
      stopIds: current.stops.map((s) => s.id),
      version: stale,
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: "version_conflict", details: { currentVersion: current.route.version } });
    const patch = await owner.api.patch(`/stops/${current.stops[0]!.id}`, { nights: 9, version: stale });
    expect(patch.status).toBe(409);
  });

  it("rejects a reorder that drops or duplicates stops", async () => {
    const current = (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body;
    const ids = current.stops.map((s) => s.id);
    const res = await owner.api.put(`/routes/${MAIN}/order`, { stopIds: [...ids.slice(1), ids[1]], version: current.route.version });
    expect(res.status).toBe(400);
  });

  it("adds, edits and removes a stop", async () => {
    let view = (await editor.api.get<RouteView>(`/routes/${SHANGHAI}`)).body;
    const added = await editor.api.post<RouteView>(`/routes/${SHANGHAI}/stops`, {
      cityCode: "ckg",
      nights: 2,
      position: 3,
      arriveMode: "hsr",
      version: view.route.version,
    });
    expect(added.status).toBe(201);
    view = added.body;
    expect(view.stops[3]).toMatchObject({ city: { code: "CKG" }, nights: 2, arriveMode: "hsr", order: 3 });
    expect(view.checks.totalNights).toBe(34);

    const stopId = view.stops[3]!.id;
    const edited = await editor.api.patch<RouteView>(`/stops/${stopId}`, {
      nights: 3,
      arriveNote: "Overnight train",
      notes: "Try the hotpot",
      version: view.route.version,
    });
    expect(edited.body.stops[3]).toMatchObject({ nights: 3, arriveNote: "Overnight train", notes: "Try the hotpot" });
    expect(edited.body.checks.totalNights).toBe(35);

    const removed = await editor.api.del<RouteView>(`/stops/${stopId}?version=${edited.body.route.version}`);
    expect(removed.status).toBe(200);
    expect(removed.body.stops.map((s) => s.city.code)).not.toContain("CKG");
    expect(removed.body.checks.totalNights).toBe(32);
  });

  it("flags a China entry over 30 days", async () => {
    const view = (await owner.api.get<RouteView>(`/routes/${SHANGHAI}`)).body;
    const beijing = view.stops.find((s) => s.city.code === "BJS")!;
    // Shanghai 6 and Nanjing 3 nights, then 21 in Beijing: 30 nights, 31 days in one entry.
    const res = await owner.api.patch<RouteView>(`/stops/${beijing.id}`, { nights: 21, version: view.route.version });
    // Every country on the route has an entry rule now; this is China's.
    const check = res.body.checks.checks.find((c) => c.id === "visa-days-CN-1")!;
    expect(check).toMatchObject({ level: "error", title: "China entry 1: 31 of 30 days" });
    expect(res.body.checks.checks.find((c) => c.id === "visa-days-KR-1")).toMatchObject({ level: "ok", title: "South Korea entry 1: 5 of 180 days" });
    expect(res.body.checks.visa.find((v) => v.countryIso === "CN")).toMatchObject({ kind: "visa-free", passport: "CA", checkedOn: "2026-12-05", sourceUrl: "https://travel.gc.ca/destinations/china" });
    // Put it back.
    await owner.api.patch(`/stops/${beijing.id}`, { nights: 6, version: res.body.route.version });
  });
});

describe("tagged routes", () => {
  let copyId: string;

  it("duplicates a route with its stops and plans, plus lineage", async () => {
    const res = await editor.api.post<RouteView>(`/trips/${TRIP}/routes`, { fromRouteId: SHANGHAI, name: "Budget" });
    expect(res.status).toBe(201);
    copyId = res.body.route.id;
    expect(res.body.route).toMatchObject({ name: "Budget", tags: ["older", "cost estimate"], isCurrent: false, version: 0 });
    expect(res.body.route.derivedFrom).toEqual({ id: SHANGHAI, name: "With Shanghai" });
    const source = (await editor.api.get<RouteView>(`/routes/${SHANGHAI}`)).body;
    expect(res.body.stops.map((s) => [s.city.code, s.nights])).toEqual(source.stops.map((s) => [s.city.code, s.nights]));
    expect(res.body.stops.map((s) => s.id)).not.toEqual(source.stops.map((s) => s.id));
    expect(res.body.stops[0]!.planned.map((p) => p.id).sort()).toEqual(["act-sel-gyeongbokgung"]);
  });

  it("renames, tags and marks a route as current (only one current)", async () => {
    const res = await editor.api.patch<RouteView>(`/routes/${copyId}`, {
      name: "Budget plan",
      tags: ["budget"],
      isCurrent: true,
      version: 0,
    });
    expect(res.body.route).toMatchObject({ name: "Budget plan", tags: ["budget"], isCurrent: true, version: 1 });
    const trip = (await editor.api.get<TripDetail>(`/trips/${TRIP}`)).body;
    expect(trip.routes.filter((r) => r.isCurrent).map((r) => r.id)).toEqual([copyId]);
    await editor.api.patch(`/routes/${MAIN}`, { isCurrent: true, version: (await editor.api.get(`/routes/${MAIN}`)).body.route.version });
  });

  it("creates an empty route", async () => {
    const res = await editor.api.post<RouteView>(`/trips/${TRIP}/routes`, { name: "Scratch" });
    expect(res.body.stops).toEqual([]);
    expect(res.body.checks).toMatchObject({ totalNights: 0, returnDate: "2027-09-13" });
  });

  it("only lets the owner delete a route", async () => {
    expect((await editor.api.del(`/routes/${copyId}`)).status).toBe(403);
    expect((await owner.api.del(`/routes/${copyId}`)).status).toBe(204);
    expect((await owner.api.get(`/routes/${copyId}`)).status).toBe(404);
  });
});

describe("shared activity library", () => {
  let activityId: string;

  it("adds an activity to Wuhan once and shows it in every route through Wuhan", async () => {
    const created = await editor.api.post<LibraryActivity>("/activities", {
      tripId: TRIP,
      cityCode: "WUH",
      title: "Wuhan Yangtze River Bridge walk",
      tags: ["tech", "Culture"],
      costCad: 20,
    });
    expect(created.status).toBe(201);
    activityId = created.body.id;
    expect(created.body).toMatchObject({ cityCode: "WUH", tags: ["culture", "tech"], votes: 0, plannedIn: [] });

    // A second route through Wuhan sees the same activity.
    const dup = await editor.api.post<RouteView>(`/trips/${TRIP}/routes`, { fromRouteId: MAIN, name: "Main v2" });
    for (const routeId of [MAIN, dup.body.route.id]) {
      const lib = (await editor.api.get<StopLibrary[]>(`/routes/${routeId}/library`)).body;
      const wuh = lib.find((l) => l.cityCode === "WUH")!;
      expect(wuh.activities.map((a) => a.id)).toContain(activityId);
    }
    // ...and a route that skips Wuhan does not.
    const shanghai = (await editor.api.get<StopLibrary[]>(`/routes/${SHANGHAI}/library`)).body;
    expect(shanghai.flatMap((l) => l.activities.map((a) => a.id))).not.toContain(activityId);
  });

  it("marks an activity planned at a stop", async () => {
    const view = (await editor.api.get<RouteView>(`/routes/${MAIN}`)).body;
    const wuh = view.stops.find((s) => s.city.code === "WUH")!;
    const res = await editor.api.put<RouteView>(`/stops/${wuh.id}/plans/${activityId}`);
    expect(res.body.stops.find((s) => s.id === wuh.id)!.planned.map((p) => p.id)).toContain(activityId);
    const lib = (await editor.api.get<StopLibrary[]>(`/routes/${MAIN}/library`)).body;
    expect(lib.find((l) => l.stopId === wuh.id)!.activities.find((a) => a.id === activityId)!.planned).toBe(true);
    const trip = (await editor.api.get<LibraryActivity[]>(`/trips/${TRIP}/activities`)).body;
    expect(trip.find((a) => a.id === activityId)!.plannedIn.map((p) => p.routeId)).toContain(MAIN);

    // Planning it at a stop in another city is refused.
    const seoul = view.stops.find((s) => s.city.code === "SEL")!;
    expect((await editor.api.put(`/stops/${seoul.id}/plans/${activityId}`)).status).toBe(400);

    const unplanned = await editor.api.del<RouteView>(`/stops/${wuh.id}/plans/${activityId}`);
    expect(unplanned.body.stops.find((s) => s.id === wuh.id)!.planned.map((p) => p.id)).not.toContain(activityId);
  });

  it("edits an activity everywhere it appears, including clearing a field", async () => {
    const res = await editor.api.patch<LibraryActivity>(`/activities/${activityId}`, {
      title: "Yangtze River Bridge walk",
      when: { weekdays: [6] },
      costCad: null,
    });
    expect(res.body).toMatchObject({ title: "Yangtze River Bridge walk", when: { weekdays: [6] }, costCad: null });
    const city = (await viewer.api.get<LibraryActivity[]>(`/cities/WUH/activities?tripId=${TRIP}`)).body;
    expect(city.find((a) => a.id === activityId)!.title).toBe("Yangtze River Bridge walk");
  });

  it("filters the city library and searches cities", async () => {
    const res = await viewer.api.get<{ code: string; name: string }[]>("/cities?q=chong");
    expect(res.body[0]).toMatchObject({ code: "CKG", name: "Chongqing" });
    const byCode = await viewer.api.get<{ code: string }[]>("/cities?q=hkg");
    expect(byCode.body[0]!.code).toBe("HKG");
    // Stations are not offered as stops.
    const stations = await viewer.api.get<{ code: string }[]>("/cities?q=longyang");
    expect(stations.body).toEqual([]);
  });

  it("lists only the ideas in the cities a route stops in, when asked for one route", async () => {
    type Page = { items: LibraryActivity[]; total: number };
    const stops = (await viewer.api.get<{ stops: { city: { code: string } }[] }>(`/routes/${MAIN}`)).body.stops;
    const onRoute = new Set(stops.map((s) => s.city.code));
    const all = (await viewer.api.get<Page>(`/trips/${TRIP}/activities/page?limit=100`)).body;
    const route = (await viewer.api.get<Page>(`/trips/${TRIP}/activities/page?route=${MAIN}&limit=100`)).body;
    expect(route.total).toBeGreaterThan(0);
    expect(route.items.every((a) => onRoute.has(a.cityCode))).toBe(true);
    // The seed has ideas for cities the main route doesn't visit, so the route's list is the shorter one.
    expect(route.total).toBeLessThan(all.total);
    // It combines with the other filters, and a route that isn't this trip's matches nothing.
    const city = (await viewer.api.get<Page>(`/trips/${TRIP}/activities/page?route=${MAIN}&city=WUH&limit=100`)).body;
    expect(city.items.length).toBeGreaterThan(0);
    expect(city.items.every((a) => a.cityCode === "WUH")).toBe(true);
    expect((await viewer.api.get<Page>(`/trips/${TRIP}/activities/page?route=rt_not_a_route`)).body.total).toBe(0);
  });

  it("collects votes and comments from the group", async () => {
    const up = await viewer.api.put<LibraryActivity>("/activities/act-csx-orange-isle/vote", { value: 1 });
    expect(up.body).toMatchObject({ votes: 1, myVote: 1 });
    await editor.api.put("/activities/act-csx-orange-isle/vote", { value: 1 });
    const changed = await viewer.api.put<LibraryActivity>("/activities/act-csx-orange-isle/vote", { value: -1 });
    expect(changed.body).toMatchObject({ votes: 0, myVote: -1, ups: 1, downs: 1 });
    // Swipe to vote asks for the ideas this member hasn't voted on yet.
    const unvoted = await viewer.api.get<{ items: LibraryActivity[] }>(`/trips/${TRIP}/activities/page?city=CSX&unvoted=true&limit=100`);
    expect(unvoted.body.items.map((a) => a.id)).not.toContain("act-csx-orange-isle");
    const all = await viewer.api.get<{ items: LibraryActivity[] }>(`/trips/${TRIP}/activities/page?city=CSX&limit=100`);
    expect(all.body.items.map((a) => a.id)).toContain("act-csx-orange-isle");
    // The group-taste chart asks for every idea anyone voted on, liked or not.
    await editor.api.put("/activities/act-csx-stinky-tofu/vote", { value: -1 });
    const voted = await viewer.api.get<{ items: LibraryActivity[]; total: number }>(`/trips/${TRIP}/activities/page?voted=true&limit=100`);
    expect(voted.body.items.map((a) => a.id)).toEqual(expect.arrayContaining(["act-csx-orange-isle", "act-csx-stinky-tofu"]));
    expect(voted.body.items.every((a) => (a.ups ?? 0) + (a.downs ?? 0) > 0)).toBe(true);
    expect(voted.body.total).toBeLessThan(all.body.items.length + 1000);
    await editor.api.put("/activities/act-csx-stinky-tofu/vote", { value: 0 });
    const cleared = await viewer.api.put<LibraryActivity>("/activities/act-csx-orange-isle/vote", { value: 0 });
    expect(cleared.body).toMatchObject({ votes: 1, myVote: 0 });

    const comment = await viewer.api.post("/activities/act-csx-orange-isle/comments", { text: "Must do, it's on the way" });
    expect(comment.status).toBe(201);
    expect(comment.body).toEqual([expect.objectContaining({ text: "Must do, it's on the way", author: { id: viewer.id, name: "Viewer Friend" } })]);
    const lib = (await viewer.api.get<StopLibrary[]>(`/routes/${MAIN}/library`)).body;
    const orangeIsle = lib.flatMap((l) => l.activities).find((a) => a.id === "act-csx-orange-isle")!;
    expect(orangeIsle).toMatchObject({ votes: 1, commentCount: 1 });
    expect((await stranger.api.put("/activities/act-csx-orange-isle/vote", { value: 1 })).status).toBe(404);
  });
});

describe("compare", () => {
  it("compares Main and With Shanghai", async () => {
    const res = await viewer.api.get<CompareResult>(`/compare?a=${MAIN}&b=${SHANGHAI}`);
    expect(res.status).toBe(200);
    const c = res.body;
    expect(c.shared.sort()).toEqual(["Bangkok", "Beijing", "Chiang Mai", "Seoul", "Taipei"]);
    expect(c.onlyA.sort()).toEqual(["Busan", "Changsha", "Guangzhou", "Hong Kong", "Shenzhen", "Wuhan"]);
    expect(c.onlyB.sort()).toEqual(["Nanjing", "Shanghai"]);
    // Each list runs in its route's own order, not in whatever order the database found the stops (Main has
    // Wuhan right after Hong Kong since the reorder above).
    const again = (await viewer.api.get<CompareResult>(`/compare?a=${MAIN}&b=${SHANGHAI}`)).body;
    expect(again.onlyA).toEqual(["Busan", "Hong Kong", "Wuhan", "Shenzhen", "Guangzhou", "Changsha"]);
    expect(again.shared.slice(0, 3)).toEqual(["Seoul", "Taipei", "Beijing"]);
    expect(c.nightsByCountry.find((n) => n.iso === "CN")).toMatchObject({ a: 17, b: 15 });
    expect(c.nightsByCountry.find((n) => n.iso === "HK")).toMatchObject({ a: 3, b: 0 });
    expect(c.activitiesGained.map((a) => a.id).sort()).toEqual([
      "act-bkk-yaowarat",
      "act-bund",
      "act-cnx-sunday-market",
      "act-nkg-city-wall",
      "act-shanghai-tower",
      "act-tpe-taipei-101",
    ]);
    expect(c.activitiesLost.map((a) => a.id)).toContain("act-wuh-yellow-crane");
  });
});

describe("budget (stretch)", () => {
  let routeId: string;

  it("starts with the seeded traveller count and no stop estimates", async () => {
    const trip = (await owner.api.get<TripDetail>(`/trips/${TRIP}`)).body;
    expect(trip.trip.travellers).toBe(4);
    const dup = await editor.api.post<RouteView>(`/trips/${TRIP}/routes`, { fromRouteId: MAIN, name: "Budget test" });
    routeId = dup.body.route.id;
    const b = dup.body.budget;
    expect(b.travellers).toBe(4);
    expect(b.perPerson).toMatchObject({ stay: 0, travel: 0 });
    expect(b.perPerson.activities).toBe(dup.body.plannedCostCad);
    expect(b.missing).toMatchObject({ stayNights: 39, travelLegs: 11 });
  });

  it("adds stay and travel estimates per person and for the group", async () => {
    const view = (await editor.api.get<RouteView>(`/routes/${routeId}`)).body;
    // Seoul, 4 nights.
    const seoul = view.stops[0]!;
    const res = await editor.api.patch<RouteView>(`/stops/${seoul.id}`, {
      stayCadPerNight: 60,
      arriveCostCad: 900,
      version: view.route.version,
    });
    expect(res.status).toBe(200);
    const b = res.body.budget;
    const activities = b.perPerson.activities;
    expect(b.perPerson).toEqual({ stay: 240, travel: 900, activities, total: 1140 + activities });
    expect(b.group.total).toBe((1140 + activities) * 4);
    expect(b.missing).toMatchObject({ stayNights: 35, travelLegs: 10 });
    expect(res.body.stops[0]).toMatchObject({ stayCadPerNight: 60, arriveCostCad: 900 });
  });

  it("clears an estimate with null and leaves absent fields alone", async () => {
    const view = (await editor.api.get<RouteView>(`/routes/${routeId}`)).body;
    const res = await editor.api.patch<RouteView>(`/stops/${view.stops[0]!.id}`, {
      stayCadPerNight: null,
      version: view.route.version,
    });
    expect(res.body.stops[0]!.stayCadPerNight ?? null).toBeNull();
    expect(res.body.stops[0]!.arriveCostCad).toBe(900);
    expect(res.body.budget.perPerson.stay).toBe(0);
    expect(res.body.budget.missing.stayNights).toBe(39);
  });

  it("copies estimates when a route is duplicated", async () => {
    const dup = await editor.api.post<RouteView>(`/trips/${TRIP}/routes`, { fromRouteId: routeId, name: "Budget copy" });
    expect(dup.body.stops[0]!.arriveCostCad).toBe(900);
    expect(dup.body.budget.perPerson.travel).toBe(900);
  });

  it("changes the group total when the owner changes the traveller count", async () => {
    expect((await editor.api.patch(`/trips/${TRIP}`, { travellers: 2 })).status).toBe(403);
    expect((await owner.api.patch(`/trips/${TRIP}`, { travellers: 2 })).status).toBe(200);
    const view = (await owner.api.get<RouteView>(`/routes/${routeId}`)).body;
    expect(view.budget.travellers).toBe(2);
    expect(view.budget.group.total).toBe(view.budget.perPerson.total * 2);
    const trip = (await owner.api.get<TripDetail>(`/trips/${TRIP}`)).body;
    expect(trip.routes.find((r) => r.id === routeId)!.perPersonCad).toBe(view.budget.perPerson.total);
    expect((await owner.api.patch(`/trips/${TRIP}`, { travellers: 0 })).status).toBe(400);
    await owner.api.patch(`/trips/${TRIP}`, { travellers: 4 });
  });

  it("includes each side's budget in compare", async () => {
    const res = await viewer.api.get<CompareResult>(`/compare?a=${MAIN}&b=${routeId}`);
    expect(res.body.budget.b.perPerson.travel).toBe(900);
    expect(res.body.budget.a.travellers).toBe(4);
    expect(res.body.estimate.a.perPerson.total).toBeGreaterThan(res.body.budget.a.perPerson.total);
    expect(res.body.estimate.b.known.travel).toBe(900);
  });
});

describe("the whole-trip cost estimate", () => {
  it("estimates every kind of spending for the seeded route, flights from and to home included", async () => {
    const view = (await viewer.api.get<RouteView>(`/routes/${MAIN}`)).body;
    const e = view.estimate;
    // 39 nights across South Korea, Taiwan, Hong Kong, China and Thailand from Toronto, mid-range: far above the
    // few planned activities that were the whole "budget" before.
    expect(e.perPerson.total).toBeGreaterThan(6000);
    expect(e.perPerson.total).toBeLessThan(14000);
    for (const k of ["stay", "food", "activities", "local", "travel"] as const) expect(e.perPerson[k], k).toBeGreaterThan(0);
    expect(e.style).toEqual({ stay: 3, food: 3, activities: 3, flight: 1 });
    expect(e.notIncluded).toEqual([]);
    expect(e.homeTravel).toBeGreaterThan(800);
    expect(e.stops).toHaveLength(view.stops.length);
    expect(e.low).toBeLessThan(e.perPerson.total);
    expect(e.high).toBeGreaterThan(e.perPerson.total);
    expect(e.travellers).toBe(4);
    expect(e.group.total).toBeCloseTo(e.perPerson.total * 4, 0);
    expect(e.known.total).toBeCloseTo(view.budget.perPerson.total, 0);

    const trip = (await viewer.api.get<TripDetail>(`/trips/${TRIP}`)).body;
    expect(trip.routes.find((r) => r.id === MAIN)!.estimatePerPersonCad).toBe(e.perPerson.total);
  });

  it("lets only the owner save the style, and the estimate follows it", async () => {
    const before = (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body.estimate;
    expect((await editor.api.patch(`/trips/${TRIP}`, { styleStay: 5 })).status).toBe(403);
    for (const bad of [{ styleStay: 0 }, { styleFood: 6 }, { styleActivities: 2.5 }]) {
      expect((await owner.api.patch(`/trips/${TRIP}`, bad)).status).toBe(400);
    }
    const saved = await owner.api.patch<{ styleStay: number; styleFood: number; styleActivities: number }>(`/trips/${TRIP}`, { styleStay: 5, styleFood: 1 });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ styleStay: 5, styleFood: 1 });

    const view = (await viewer.api.get<RouteView>(`/routes/${MAIN}`)).body;
    expect(view.trip).toMatchObject({ styleStay: 5, styleFood: 1 });
    expect(view.estimate.style).toEqual({ stay: 5, food: 1, activities: 3, flight: 1 });
    expect(view.estimate.perPerson.stay).toBeGreaterThan(before.perPerson.stay * 2);
    expect(view.estimate.perPerson.food).toBeLessThan(before.perPerson.food);
    expect(view.estimate.perPerson.activities).toBe(before.perPerson.activities);
    expect(view.estimate.perPerson.travel).toBe(before.perPerson.travel);

    // Another setting leaves the style alone.
    await owner.api.patch(`/trips/${TRIP}`, { budgetPerPerson: 9000 });
    expect((await owner.api.get<RouteView>(`/routes/${MAIN}`)).body.estimate.style).toEqual({ stay: 5, food: 1, activities: 3, flight: 1 });
    await owner.api.patch(`/trips/${TRIP}`, { styleStay: 3, styleFood: 3, styleActivities: 3, budgetPerPerson: null });
    expect((await owner.api.get<RouteView>(`/routes/${MAIN}`)).body.estimate.perPerson.total).toBe(before.perPerson.total);
  });

  it("uses a chosen hotel's price and a ticket's price in place of the model", async () => {
    const dup = await editor.api.post<RouteView>(`/trips/${TRIP}/routes`, { fromRouteId: MAIN, name: "Estimate test" });
    const seoul = dup.body.stops[0]!;
    const modelled = dup.body.estimate.stops[0]!;
    expect(modelled).toMatchObject({ stayKnown: false, travelKnown: false });
    const res = await editor.api.patch<RouteView>(`/stops/${seoul.id}`, { stayCadPerNight: 60, arriveCostCad: 900, version: dup.body.route.version });
    expect(res.body.estimate.stops[0]).toMatchObject({ stay: 60 * seoul.nights, travel: 900, stayKnown: true, travelKnown: true });
    expect(res.body.estimate.known).toMatchObject({ stay: 60 * seoul.nights, travel: 900 });
    expect(res.body.estimate.stops[0]!.food).toBe(modelled.food);
  });
});

describe("pathfinding (stretch)", () => {
  it("finds the fastest way from Chongqing to Hong Kong", async () => {
    const res = await viewer.api.get<PathResult>("/paths?from=CKG&to=HKG&by=minutes");
    expect(res.body.found).toBe(true);
    expect(res.body.cities.map((c) => c.code)).toEqual(["CKG", "CAN", "SZX", "HKG"]);
    expect(res.body.legs.map((l) => l.mode)).toEqual(["flight", "hsr", "train"]);
    expect(res.body.totalMinutes).toBe(183);
  });

  it("reads railOnly=false as false, so an unticked box still finds flights", async () => {
    const res = await viewer.api.get<PathResult>("/paths?from=CKG&to=HKG&by=minutes&railOnly=false");
    expect(res.body.railOnly).toBe(false);
    expect(res.body.legs.map((l) => l.mode)).toEqual(["flight", "hsr", "train"]);
    expect(res.body.totalMinutes).toBe(183);
    expect((await viewer.api.get("/paths?from=CKG&to=HKG&railOnly=maybe")).status).toBe(400);
  });

  it("finds a rail-only route when one exists", async () => {
    const res = await viewer.api.get<PathResult>("/paths?from=SIA&to=HKG&by=minutes&railOnly=true");
    expect(res.body.found).toBe(true);
    expect(res.body.legs.every((l) => ["hsr", "train", "maglev"].includes(l.mode))).toBe(true);
    expect(res.body.cities.at(-1)!.code).toBe("HKG");
  });

  it("answers that no train exists from Tokyo to Beijing", async () => {
    const res = await viewer.api.get<PathResult>("/paths?from=TYO&to=BJS&railOnly=true");
    expect(res.body).toMatchObject({ found: false, legs: [] });
  });

  it("counts hops", async () => {
    const res = await viewer.api.get<PathResult>("/paths?from=CKG&to=HKG&by=hops");
    expect(res.body.legs).toHaveLength(2);
  });
});

describe("live updates", () => {
  /** Opens the trip's event stream as `token` and collects parsed events. */
  async function openStream(baseUrl: string, token: string) {
    const controller = new AbortController();
    const res = await fetch(`${baseUrl}/trips/${TRIP}/live`, {
      headers: { authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const events: { event: string; data: any }[] = [];
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    void (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let cut: number;
          while ((cut = buffer.indexOf("\n\n")) >= 0) {
            const block = buffer.slice(0, cut);
            buffer = buffer.slice(cut + 2);
            const event = /^event: (.+)$/m.exec(block)?.[1];
            const data = /^data: (.+)$/m.exec(block)?.[1];
            if (event && data) events.push({ event, data: JSON.parse(data) });
          }
        }
      } catch {
        /* aborted */
      }
    })();
    const waitFor = async (pred: (e: { event: string; data: any }) => boolean) => {
      for (let i = 0; i < 100; i++) {
        const hit = events.find(pred);
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(`event not received; got ${JSON.stringify(events)}`);
    };
    return { events, waitFor, close: () => controller.abort() };
  }

  it("streams presence and other people's changes to everyone on the trip", async () => {
    const address = await h.app.listen({ port: 0, host: "127.0.0.1" });
    const ownerStream = await openStream(address, owner.token);
    const editorStream = await openStream(address, editor.token);
    try {
      const presence = await ownerStream.waitFor(
        (e) => e.event === "presence" && e.data.some((p: { id: string }) => p.id === editor.id),
      );
      expect(presence.data.map((p: { name: string }) => p.name)).toEqual(expect.arrayContaining(["Trip Owner", "Editor Friend"]));

      const view = (await editor.api.get<RouteView>(`/routes/${SHANGHAI}`)).body;
      await editor.api.patch(`/stops/${view.stops[0]!.id}`, { notes: "Live!", version: view.route.version });
      const change = await ownerStream.waitFor((e) => e.event === "change" && e.data.kind === "route");
      expect(change.data).toEqual({ kind: "route", routeId: SHANGHAI, by: editor.id });

      // Strangers cannot listen in.
      const res = await fetch(`${address}/trips/${TRIP}/live`, { headers: { authorization: `Bearer ${stranger.token}` } });
      expect(res.status).toBe(404);
    } finally {
      ownerStream.close();
      editorStream.close();
    }
  });
});

describe("deleting activities", () => {
  it("removes an activity from every route, with its comments (editors only)", async () => {
    const created = await editor.api.post<LibraryActivity>("/activities", { tripId: TRIP, cityCode: "PUS", title: "Temporary idea" });
    const id = created.body.id;
    const busan = (await editor.api.get<RouteView>(`/routes/${MAIN}`)).body.stops.find((s) => s.city.code === "PUS")!;
    await editor.api.put(`/stops/${busan.id}/plans/${id}`);
    await viewer.api.post(`/activities/${id}/comments`, { text: "Maybe" });

    expect((await viewer.api.del(`/activities/${id}`)).status).toBe(403);
    expect((await editor.api.del(`/activities/${id}`)).status).toBe(204);

    const after = (await editor.api.get<RouteView>(`/routes/${MAIN}`)).body.stops.find((s) => s.id === busan.id)!;
    expect(after.planned.map((p) => p.id)).not.toContain(id);
    const library = (await editor.api.get<LibraryActivity[]>(`/trips/${TRIP}/activities`)).body;
    expect(library.map((a) => a.id)).not.toContain(id);
    const orphanComments = await h.db.query("MATCH (c:Comment {text: 'Maybe'}) RETURN count(c) AS n");
    expect(Number((orphanComments[0] as { n: number }).n)).toBe(0);
  });
});

describe("export (stretch)", () => {
  it("exports the itinerary as text and as a calendar file", async () => {
    // Nothing on With Shanghai has a single fixed date, so plan one in Shanghai (Sep 21 to 27) for the calendar.
    const cruise = await editor.api.post<LibraryActivity>("/activities", {
      tripId: TRIP,
      cityCode: "SHA",
      title: "Huangpu River night cruise with the Bund and Lujiazui lit up",
      when: { on: "2027-09-25" },
    });
    expect(cruise.status).toBe(201);
    onTestFinished(() => editor.api.del(`/activities/${cruise.body.id}`).then(() => undefined));
    const sha = (await editor.api.get<RouteView>(`/routes/${SHANGHAI}`)).body.stops.find((s) => s.city.code === "SHA")!;
    expect((await editor.api.put(`/stops/${sha.id}/plans/${cruise.body.id}`)).status).toBe(200);

    const txt = await viewer.api.get(`/routes/${SHANGHAI}/export.txt`);
    expect(txt.headers["content-type"]).toContain("text/plain");
    expect(txt.text).toContain("Sample trip: East Asia: With Shanghai");
    expect(txt.text).toContain("Shanghai, China (6 nights)");

    const ics = await viewer.api.get(`/routes/${SHANGHAI}/export.ics`);
    expect(ics.headers["content-type"]).toContain("text/calendar");
    expect(ics.text).toMatch(/^BEGIN:VCALENDAR\r\n/);
    expect(ics.text).toContain("DTSTART;VALUE=DATE:20270913");
    expect(ics.text).toContain("DTSTART;VALUE=DATE:20270925");
    expect(ics.text).toContain("SUMMARY:Huangpu River night cruise with the Bund and Lujiazui lit up");
    expect(ics.text.split("\r\n").every((line) => Buffer.byteLength(line) <= 75)).toBe(true);
  });
});

describe("trips", () => {
  it("creates a new trip with the caller as owner and an empty current route", async () => {
    const res = await stranger.api.post("/trips", { name: "Weekend", startDate: "2027-08-01" });
    expect(res.status).toBe(201);
    const trip = (await stranger.api.get<TripDetail>(`/trips/${res.body.id}`)).body;
    expect(trip.role).toBe("owner");
    expect(trip.routes).toEqual([expect.objectContaining({ name: "Main", isCurrent: true, stopCount: 0 })]);
    const mine = (await stranger.api.get<{ id: string }[]>("/trips")).body;
    expect(mine.map((t) => t.id)).toEqual([res.body.id]);
  });

  it("recomputes every date when the trip start moves", async () => {
    const market = (v: RouteView) => v.checks.events.find((e) => e.activityId === "act-cnx-sunday-market")!;
    // From Sep 13, Chiang Mai is Mon Oct 11 to Fri Oct 15: the Sunday market is missed.
    const before = (await owner.api.get<RouteView>(`/routes/${SHANGHAI}`)).body;
    expect(market(before)).toMatchObject({ fits: false, stopArrive: "2027-10-11", stopDepart: "2027-10-15" });
    await owner.api.patch(`/trips/${TRIP}`, { startDate: "2027-09-16" });
    const view = (await owner.api.get<RouteView>(`/routes/${SHANGHAI}`)).body;
    expect(view.stops[0]!.arrive).toBe("2027-09-16");
    // Three days later, Chiang Mai is Thu Oct 14 to Mon Oct 18, over Sunday Oct 17.
    expect(market(view)).toMatchObject({ fits: true, stopArrive: "2027-10-14", stopDepart: "2027-10-18" });
    await owner.api.patch(`/trips/${TRIP}`, { startDate: "2027-09-13" });
  });
});
