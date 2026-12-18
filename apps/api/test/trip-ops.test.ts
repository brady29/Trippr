import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppError } from "../src/errors";
import type { LiveChange } from "../src/live";
import { createRepositories } from "../src/repositories";
import { createFx } from "../src/services/fx/service";
import { createGuards } from "../src/services/guards";
import { noGeocoder } from "../src/services/places/geocoder";
import { createPlaces } from "../src/services/places/service";
import { createTripOps, type Actor, type TripOps } from "../src/services/trip-ops";
import { signIn, startHarness, type Harness } from "./harness";

// The trip operations on their own: no HTTP, only the database and a list that records what open clients are told.

const TRIP = "asia-2027";
const MAIN = "route-main";

let h: Harness;
let ops: TripOps;
let owner: Actor;
let editor: Actor;
let viewer: Actor;
let stranger: Actor;
const told: { tripId: string; change: LiveChange; by: string }[] = [];

const refusal = async (run: Promise<unknown>): Promise<AppError> => {
  try {
    await run;
  } catch (e) {
    if (e instanceof AppError) return e;
    throw e;
  }
  throw new Error("Expected a refusal");
};

beforeAll(async () => {
  h = await startHarness();
  const people = await Promise.all(["Olive Owner", "Eddie Editor", "Vera Viewer", "Sam Stranger"].map((name) => signIn(h.app, name)));
  const [o, e, v, s] = people as [(typeof people)[number], (typeof people)[number], (typeof people)[number], (typeof people)[number]];
  await o.api.post(`/invites/${h.ownerInvite}/accept`);
  for (const [who, role] of [
    [e, "editor"],
    [v, "viewer"],
  ] as const) {
    const invite = await o.api.post(`/trips/${TRIP}/invites`, { role });
    await who.api.post(`/invites/${invite.body.token}/accept`);
  }
  const actor = (p: { id: string }): Actor => ({ id: p.id, name: null });
  owner = actor(o);
  editor = actor(e);
  viewer = actor(v);
  stranger = actor(s);

  const repos = createRepositories(h.db);
  ops = createTripOps({
    repos,
    guards: createGuards(repos),
    places: createPlaces({ repos, geocoder: noGeocoder }),
    fx: createFx({ repos, enabled: false }),
    ideas: { ensure: async () => {} },
    notify: (tripId, change, by) => told.push({ tripId, change, by }),
  });
});

afterAll(async () => {
  await h?.close();
});

describe("who may do what", () => {
  it("shows the route to any member and hides that it exists from anyone else", async () => {
    expect((await ops.routes.get(viewer, MAIN)).role).toBe("viewer");
    expect(await refusal(ops.routes.get(stranger, MAIN))).toMatchObject({ status: 404, code: "not_found" });
  });

  it("refuses a viewer who tries to change the route", async () => {
    const view = await ops.routes.get(viewer, MAIN);
    const first = view.stops[0]!;
    expect(await refusal(ops.routes.patchStop(viewer, first.id, { nights: first.nights + 1, version: view.route.version }))).toMatchObject({ status: 403, code: "forbidden" });
    expect((await ops.routes.get(viewer, MAIN)).route.version).toBe(view.route.version);
  });

  it("lets a viewer vote and comment", async () => {
    const idea = (await ops.activities.list(viewer, TRIP))[0]!;
    expect((await ops.activities.vote(viewer, idea.id, { value: 1 }))?.myVote).toBe(1);
    expect((await ops.activities.comment(viewer, idea.id, { text: "Yes please" })).at(-1)).toMatchObject({ text: "Yes please" });
  });

  it("changes nothing as the demo account, whatever its role", async () => {
    const view = await ops.routes.get(owner, MAIN);
    const demo: Actor = { ...owner, isDemo: true };
    expect(await refusal(ops.routes.patchStop(demo, view.stops[0]!.id, { nights: 9, version: view.route.version }))).toMatchObject({ status: 403 });
    expect(await refusal(ops.activities.create(demo, { tripId: TRIP, cityCode: view.stops[0]!.city.code, title: "Nope" }))).toMatchObject({ status: 403 });
    // Looking is fine, and the ledger says it can't be edited.
    expect((await ops.expenses.ledger(demo, TRIP)).canEdit).toBe(false);
  });
});

describe("route-structure writes", () => {
  it("adds a stop, answers with the whole route and tells open clients", async () => {
    const before = await ops.routes.get(editor, MAIN);
    told.length = 0;
    const after = await ops.routes.addStop(editor, MAIN, { cityCode: before.stops[0]!.city.code, nights: 1, position: 1, version: before.route.version });
    expect(after.stops).toHaveLength(before.stops.length + 1);
    expect(after.stops[1]).toMatchObject({ nights: 1, order: 1, city: { code: before.stops[0]!.city.code } });
    expect(after.route.version).toBeGreaterThan(before.route.version);
    expect(told).toEqual([{ tripId: TRIP, change: { kind: "route", routeId: MAIN }, by: editor.id }]);

    const removed = await ops.routes.removeStop(editor, after.stops[1]!.id, { version: after.route.version });
    expect(removed.stops.map((s) => s.city.code)).toEqual(before.stops.map((s) => s.city.code));
  });

  it("checks the input itself, whoever the caller is", async () => {
    const view = await ops.routes.get(editor, MAIN);
    const bad = await refusal(ops.routes.addStop(editor, MAIN, { cityCode: "not a code", version: view.route.version }));
    expect(bad).toMatchObject({ status: 400, code: "bad_request", message: "Invalid request" });
    expect(bad.details).toMatchObject({ fieldErrors: { cityCode: expect.any(Array) } });
    // A version sent as text, as a query string carries it, is read as a number.
    expect(await refusal(ops.routes.removeStop(editor, view.stops[0]!.id, { version: "soon" }))).toMatchObject({ status: 400 });
  });

  it("refuses a write made against an older version and names the current one", async () => {
    const view = await ops.routes.get(editor, MAIN);
    const stale = await refusal(ops.routes.reorder(editor, MAIN, { stopIds: view.stops.map((s) => s.id).reverse(), version: view.route.version - 1 }));
    expect(stale).toMatchObject({ status: 409, code: "version_conflict", details: { currentVersion: view.route.version } });
  });

  it("plans an idea at a stop only when it is in that stop's city", async () => {
    const view = await ops.routes.get(editor, MAIN);
    const [first, second] = view.stops as [(typeof view.stops)[number], (typeof view.stops)[number]];
    const idea = await ops.activities.create(editor, { tripId: TRIP, cityCode: first.city.code, title: "Ops test: morning market" });
    const planned = await ops.routes.plan(editor, first.id, idea.id, { day: 1 });
    expect(planned.stops[0]!.planned.find((a) => a.id === idea.id)).toMatchObject({ day: 1 });
    expect(await refusal(ops.routes.plan(editor, second.id, idea.id))).toMatchObject({ status: 400, message: "That activity is in a different city from this stop" });
    await ops.activities.remove(editor, idea.id);
  });
});

describe("ideas that come with a place lookup", () => {
  it("puts the links, the first comment and the pin on the new idea", async () => {
    const city = (await ops.routes.get(editor, MAIN)).stops[0]!.city;
    told.length = 0;
    const { activity, pinNote } = await ops.activities.createFound(
      editor,
      { tripId: TRIP, cityCode: city.code, title: "Ops test: rooftop bar" },
      {
        comment: "From the inbox: looks fun",
        place: { website: "https://example.com/bar", eventDate: "2027-05-12", lat: city.lat + 0.01, lon: city.lon + 0.01, address: "1 Sky Road", placeStatus: "check" },
      },
    );
    expect(pinNote).toBe(" Check the pin on the map.");
    const saved = (await ops.activities.inCity(editor, TRIP, city.code)).find((a) => a.id === activity.id)!;
    expect(saved).toMatchObject({ website: "https://example.com/bar", when: { on: "2027-05-12" }, placeStatus: "check", commentCount: 1 });
    expect(saved.lat).toBeCloseTo(city.lat + 0.01, 4);
    expect((await ops.activities.comments(editor, activity.id))[0]).toMatchObject({ text: "From the inbox: looks fun" });
    expect(told.length).toBeGreaterThan(0);
    expect(told.every((t) => t.tripId === TRIP && t.change.kind === "activities" && t.by === editor.id)).toBe(true);
    await ops.activities.remove(editor, activity.id);
  });

  it("leaves a pin someone placed by hand where it is", async () => {
    const city = (await ops.routes.get(editor, MAIN)).stops[0]!.city;
    const idea = await ops.activities.create(editor, { tripId: TRIP, cityCode: city.code, title: "Ops test: hand-placed" });
    const placed = (await ops.activities.place(editor, idea.id, { lat: city.lat, lon: city.lon }))!;
    expect(placed.placeStatus).toBe("manual");
    expect(await ops.activities.pinFound(editor, placed, { lat: city.lat + 0.2, lon: city.lon + 0.2, placeStatus: "placed" })).toBe(false);
    expect((await ops.activities.inCity(editor, TRIP, city.code)).find((a) => a.id === idea.id)!.lat).toBeCloseTo(city.lat, 4);
    await ops.activities.remove(editor, idea.id);
  });
});

describe("expenses", () => {
  it("records an expense once, however many times a device sends it", async () => {
    const body = {
      title: "Ops test: dinner",
      amount: 9000,
      currency: "CAD",
      paidBy: editor.id,
      date: "2027-05-10",
      split: { mode: "equal" as const, people: [owner.id, editor.id] },
      clientRef: "ops-test-ref-0001",
    };
    const first = await ops.expenses.create(editor, TRIP, body);
    const again = await ops.expenses.create(editor, TRIP, body);
    expect(first.created).toBe(true);
    expect(again).toMatchObject({ created: false, expense: { id: first.expense.id } });
    expect((await ops.expenses.ledger(viewer, TRIP)).expenses.filter((e) => e.title === body.title)).toHaveLength(1);
    await ops.expenses.remove(editor, first.expense.id);
  });

  it("only takes a payer who is on the trip's ledger", async () => {
    const bad = ops.expenses.create(editor, TRIP, { title: "Ops test: taxi", amount: 1000, currency: "CAD", paidBy: stranger.id, date: "2027-05-10", split: { mode: "equal", people: [editor.id] } });
    expect(await refusal(bad)).toMatchObject({ status: 400, message: "Whoever paid has to be on this trip's ledger" });
  });
});
