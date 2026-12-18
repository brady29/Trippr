import { applyEdit, arriveModeFor, deriveRoute, isPendingId, type City, type Hotel, type Hub, type Leg, type RouteEdit, type RouteView, type StopLibrary, type StopStay } from "@gadaboo/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signIn, startHarness, type Harness } from "./harness";

/**
 * The browser's Preview of a Route edit (applyEdit) against what the server returns for the same edit: the
 * dates, how each Stop is reached, its Legs and Stays, the Legs home, every Check (Leg labels included), the
 * Budget, the Estimate and the Route's name and tags must match.
 */

let h: Harness;
let editor: Awaited<ReturnType<typeof signIn>>;
const MAIN = "route-main";

beforeAll(async () => {
  h = await startHarness();
  editor = await signIn(h.app, "Brady");
  await editor.api.post(`/invites/${h.ownerInvite}/accept`);
});

afterAll(async () => {
  await h?.close();
});

const get = async () => (await editor.api.get<RouteView>(`/routes/${MAIN}`)).body;

/** A Leg as both sides must have it. The day the server stamps a new Leg with (asOf) is its own: a Preview has no clock. */
const leg = ({ asOf: _asOf, ...l }: Leg) => l;
/** A Stop's Stays, by hotel: the server lists them in no promised order. */
const stays = (list: StopStay[]) => [...list].sort((a, b) => a.hotel.id.localeCompare(b.hotel.id));

/** What the Preview has to get right; the version is the server's to bump. */
const worked = (v: RouteView) => ({
  route: { name: v.route.name, tags: v.route.tags, isCurrent: v.route.isCurrent },
  stops: v.stops.map((s) => ({
    id: s.id,
    order: s.order,
    arrive: s.arrive,
    depart: s.depart,
    nights: s.nights,
    arriveMode: s.arriveMode,
    city: s.city.code,
    country: s.country,
    legs: s.legs.map(leg),
    stays: stays(s.stays),
    planned: s.planned,
  })),
  homeLegs: v.homeLegs.map(leg),
  checks: v.checks,
  budget: v.budget,
  estimate: v.estimate,
});

/** The edit over HTTP, as the web app sends it. */
async function send(view: RouteView, edit: RouteEdit): Promise<RouteView> {
  const version = view.route.version;
  const res = await (() => {
    switch (edit.kind) {
      case "reorder":
        return editor.api.put<RouteView>(`/routes/${MAIN}/order`, { stopIds: edit.stopIds, version });
      case "setNights":
        return editor.api.put<RouteView>(`/routes/${MAIN}/nights`, { nights: edit.nights, version });
      case "patchStop":
        return editor.api.patch<RouteView>(`/stops/${edit.stopId}`, { ...edit.body, version });
      case "deleteStop":
        return editor.api.del<RouteView>(`/stops/${edit.stopId}?version=${version}`);
      case "plan":
        return editor.api.put<RouteView>(`/stops/${edit.stopId}/plans/${edit.activity.id}`);
      case "unplan":
        return editor.api.del<RouteView>(`/stops/${edit.stopId}/plans/${edit.activityId}`);
      case "planDay":
        return editor.api.put<RouteView>(`/stops/${edit.stopId}/plans/${edit.activityId}`, edit.body);
      case "patchRoute":
        return editor.api.patch<RouteView>(`/routes/${MAIN}`, { ...edit.body, version });
      case "addStop":
        return editor.api.post<RouteView>(`/routes/${MAIN}/stops`, { ...edit.body, version });
      case "addLeg":
        return editor.api.post<RouteView>(`/stops/${edit.stopId}/legs`, { ...edit.body, from: ref(edit.body.from), to: ref(edit.body.to), version });
      case "addHomeLeg":
        return editor.api.post<RouteView>(`/routes/${MAIN}/home-legs`, { ...edit.body, from: ref(edit.body.from), to: ref(edit.body.to), version });
      case "patchLeg": {
        const { from, to, ...rest } = edit.body;
        return editor.api.patch<RouteView>(`/legs/${edit.legId}`, { ...rest, ...(from ? { from: ref(from) } : {}), ...(to ? { to: ref(to) } : {}), version });
      }
      case "deleteLeg":
        return editor.api.del<RouteView>(`/legs/${edit.legId}?version=${version}`);
      case "setStay":
        return editor.api.put<RouteView>(`/stops/${edit.stopId}/stays/${edit.hotel.id}`, {
          status: edit.status,
          ...(edit.rooms != null ? { rooms: edit.rooms } : {}),
          ...(edit.dates ?? {}),
          ...(edit.freeCancelUntil !== undefined ? { freeCancelUntil: edit.freeCancelUntil } : {}),
          version,
        });
      case "removeStay":
        return editor.api.del<RouteView>(`/stops/${edit.stopId}/stays/${edit.hotelId}?version=${version}`);
      default:
        throw new Error(`The server has no ${edit.kind}`);
    }
  })();
  expect([200, 201]).toContain(res.status);
  return res.body;
}

const ref = (hub: Hub) => ({ kind: hub.kind, id: hub.id });
const idsOf = (v: RouteView) => [...v.stops.flatMap((s) => [s.id, ...s.legs.map((l) => l.id)]), ...v.homeLegs.map((l) => l.id)];

/** The Preview with the pending id of what it added swapped for the id the server gave it. */
function named(preview: RouteView, before: RouteView, saved: RouteView): RouteView {
  const pending = idsOf(preview).filter(isPendingId);
  if (!pending.length) return preview;
  const known = new Set(idsOf(before));
  const added = idsOf(saved).filter((id) => !known.has(id));
  expect([pending.length, added.length]).toEqual([1, 1]);
  // Wherever it appears: a Check about a Leg has the Leg's id in its own.
  return JSON.parse(JSON.stringify(preview).replaceAll(pending[0]!, added[0]!)) as RouteView;
}

async function expectParity(edit: (view: RouteView) => RouteEdit) {
  const before = await get();
  const e = edit(before);
  const preview = applyEdit(before, e);
  const saved = await send(before, e);
  expect(worked(named(preview, before, saved))).toEqual(worked(saved));
  return saved;
}

describe("Preview and server agree", () => {
  beforeAll(async () => {
    // A booked flight into Beijing that leaves the day before arrival, and a ticket home with no number.
    let view = await get();
    const bjs = view.stops.find((s) => s.city.code === "BJS")!;
    const prevDay = new Date(Date.parse(`${bjs.arrive}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    let res = await editor.api.post<RouteView>(`/stops/${bjs.id}/legs`, {
      mode: "flight",
      from: { kind: "airport", id: "WUH" },
      to: { kind: "airport", id: "PEK" },
      operator: "AC",
      number: "123",
      departAt: `${prevDay}T22:00+08:00`,
      priceCad: 410,
      status: "booked",
      version: view.route.version,
    });
    expect(res.status).toBe(201);
    view = res.body;
    res = await editor.api.post<RouteView>(`/routes/${MAIN}/home-legs`, {
      mode: "flight",
      from: { kind: "airport", id: "PEK" },
      to: { kind: "airport", id: "YYZ" },
      departAt: `${view.checks.returnDate}T10:00+08:00`,
      status: "booked",
      version: view.route.version,
    });
    expect(res.status).toBe(201);
  });

  it("derives the view the server sends, unchanged", async () => {
    const view = await get();
    expect(deriveRoute(view).view).toEqual(view);
    const { rules } = deriveRoute(view);
    expect(rules.stops.flatMap((s) => s.legs ?? []).map((l) => l.label)).toContain("Flight AC 123");
    expect(rules.home.map((l) => l.label)).toEqual(["Flight Beijing Capital → Toronto Pearson"]);
  });

  it("reorders", async () => {
    const saved = await expectParity((v) => {
      const ids = v.stops.map((s) => s.id);
      // Beijing moves up to the start of the China stretch, right after Hong Kong.
      const bjs = v.stops.find((s) => s.city.code === "BJS")!.id;
      return { kind: "reorder", stopIds: [...ids.slice(0, 4), bjs, ...ids.slice(4).filter((id) => id !== bjs)] };
    });
    // Beijing moved: its booked flight is now on the wrong day, under one Leg label.
    expect(saved.checks.checks.map((c) => c.title)).toContainEqual(expect.stringMatching(/^Flight AC 123 into Beijing departs /));
  });

  it("sets nights", async () => {
    await expectParity((v) => ({
      kind: "setNights",
      nights: [
        { stopId: v.stops[0]!.id, nights: v.stops[0]!.nights + 2 },
        { stopId: v.stops[2]!.id, nights: Math.max(1, v.stops[2]!.nights - 1) },
      ],
    }));
  });

  it("patches a stop", async () => {
    await expectParity((v) => ({ kind: "patchStop", stopId: v.stops[1]!.id, body: { nights: 6, arriveMode: "hsr", stayCadPerNight: 77, arriveCostCad: 12 } }));
  });

  it("plans, puts on a day and unplans an idea", async () => {
    const view = await get();
    const library = (await editor.api.get<StopLibrary[]>(`/routes/${MAIN}/library`)).body;
    const lib = library.find((l) => l.activities.some((a) => !a.planned))!;
    const idea = lib.activities.find((a) => !a.planned)!;
    expect(view.stops.some((s) => s.id === lib.stopId)).toBe(true);
    await expectParity(() => ({ kind: "plan", stopId: lib.stopId, activity: { id: idea.id, title: idea.title, when: idea.when ?? null, costCad: idea.costCad ?? null } }));
    await expectParity(() => ({ kind: "planDay", stopId: lib.stopId, activityId: idea.id, body: { day: 1, startTime: "10:00" } }));
    await expectParity(() => ({ kind: "unplan", stopId: lib.stopId, activityId: idea.id }));
  });

  it("renames and tags the route", async () => {
    const saved = await expectParity(() => ({ kind: "patchRoute", body: { name: "Asia, the long way", tags: ["rail", "food"], isCurrent: true } }));
    expect(saved.route).toMatchObject({ name: "Asia, the long way", tags: ["rail", "food"], isCurrent: true });
  });

  it("adds a Leg at the end of a Stop's chain and earlier in it", async () => {
    const hubs = (await editor.api.get<Hub[]>("/hubs?q=&limit=50")).body;
    const station = hubs.find((h) => h.kind === "station")!;
    const airports = hubs.filter((h) => h.kind === "airport");
    expect(station && airports.length >= 2).toBe(true);
    const at = (v: RouteView) => v.stops.find((s) => s.city.code === "BJS")!;
    // A maglev last in the chain: Beijing is now reached by train.
    const last = await expectParity((v) => ({
      kind: "addLeg",
      stopId: at(v).id,
      body: { mode: "maglev", from: station, to: station, operator: "Transrapid", priceCad: 12.5, durationMin: 8, status: "held" },
    }));
    expect(at(last)).toMatchObject({ arriveMode: "train" });
    const count = at(last).legs.length;
    // A flight with no number put first: the others move along, and the Checks name it by where it goes.
    const first = await expectParity((v) => ({
      kind: "addLeg",
      stopId: at(v).id,
      body: { mode: "flight", from: airports[0]!, to: airports[1]!, departAt: `${at(v).arrive}T07:30+08:00`, arriveAt: `${at(v).arrive}T09:45+08:00`, seq: 0, status: "booked", freeCancelUntil: "2027-01-05" },
    }));
    expect(at(first).legs).toHaveLength(count + 1);
    expect([at(first).legs[0]!.mode, at(first).legs.at(-1)!.mode, at(first).arriveMode]).toEqual(["flight", "maglev", "train"]);
  });

  it("changes a Leg: its mode, price, times and Hubs", async () => {
    const hubs = (await editor.api.get<Hub[]>("/hubs?q=&limit=50")).body;
    const other = hubs.filter((h) => h.kind === "airport").at(-1)!;
    const at = (v: RouteView) => v.stops.find((s) => s.city.code === "BJS")!;
    // The last Leg becomes a boat: so does the way Beijing is reached. Its price and operator are cleared.
    await expectParity((v) => ({ kind: "patchLeg", legId: at(v).legs.at(-1)!.id, body: { mode: "boat", priceCad: null, operator: null, number: "F7" } }));
    // The booked AC 123 moves to another day and another airport, as an idea.
    const saved = await expectParity((v) => ({
      kind: "patchLeg",
      legId: at(v).legs.find((l) => l.number === "123")!.id,
      body: { status: "idea", departAt: `${at(v).arrive}T12:00+08:00`, arriveAt: null, priceCad: 388, from: other },
    }));
    expect(at(saved).legs.find((l) => l.number === "123")).toMatchObject({ status: "idea", priceCad: 388, from: { id: other.id } });
    // The first Leg goes to the end of the chain: it now says how Beijing is reached.
    const firstLeg = at(saved).legs[0]!;
    const moved = await expectParity(() => ({ kind: "patchLeg", legId: firstLeg.id, body: { seq: 9 } }));
    expect(at(moved).legs.at(-1)!.id).toBe(firstLeg.id);
    expect(at(moved).arriveMode).toBe(arriveModeFor(firstLeg.mode));
  });

  it("removes a Leg, and the last one left says how the Stop is reached", async () => {
    const at = (v: RouteView) => v.stops.find((s) => s.city.code === "BJS")!;
    // One at a time, from the end, until none is left: then Beijing keeps the way of arriving it had.
    let view = await get();
    while (at(view).legs.length) {
      const mode = at(view).arriveMode;
      view = await expectParity((v) => ({ kind: "deleteLeg", legId: at(v).legs.at(-1)!.id }));
      const last = at(view).legs.at(-1);
      expect(at(view).arriveMode).toBe(last ? arriveModeFor(last.mode) : mode);
    }
  });

  it("adds, changes and removes a Leg home", async () => {
    const before = await get();
    const first = before.homeLegs[0]!;
    const added = await expectParity(() => ({
      kind: "addHomeLeg",
      body: { mode: "train", from: first.to, to: first.from, number: "Z1", priceCad: 60, departAt: `${before.checks.returnDate}T18:00+08:00` },
    }));
    expect(added.homeLegs.map((l) => l.seq)).toEqual([first.seq, first.seq + 1]);
    await expectParity((v) => ({ kind: "patchLeg", legId: v.homeLegs[1]!.id, body: { status: "booked", mode: "hsr", priceCad: 75, number: null } }));
    // The booked flight home leaves a day later: the home date and its Checks follow.
    const later = new Date(Date.parse(`${before.checks.returnDate}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    await expectParity((v) => ({ kind: "patchLeg", legId: v.homeLegs[0]!.id, body: { departAt: `${later}T10:00+08:00` } }));
    const removed = await expectParity((v) => ({ kind: "deleteLeg", legId: v.homeLegs[1]!.id }));
    expect(removed.homeLegs).toHaveLength(1);
    await expectParity((v) => ({ kind: "patchLeg", legId: v.homeLegs[0]!.id, body: { departAt: first.departAt } }));
  });

  it("shortlists, chooses, books and removes a Stay", async () => {
    const view = await get();
    const stop = view.stops.find((s) => s.city.code === "BJS")!;
    const tripId = view.route.tripId;
    const area = (await editor.api.post<{ id: string }>("/areas", { tripId, cityCode: "BJS", name: "Parity hutongs" })).body;
    const make = async (name: string, body: object) => {
      const made = await editor.api.post<{ id: string }>("/hotels", { tripId, areaId: area.id, name, ...body });
      expect(made.status).toBe(201);
    };
    await make("Parity Courtyard", { priceCadPerNight: 150, sleeps: 2 });
    await make("Parity Hostel", { priceCadPerNight: 35, priceBasis: "person" });
    // The hotels as the hotel drawer holds them.
    const hotels = (await editor.api.get<Hotel[]>(`/trips/${tripId}/hotels?city=BJS`)).body;
    const courtyard = hotels.find((h) => h.name === "Parity Courtyard")!;
    const hostel = hotels.find((h) => h.name === "Parity Hostel")!;
    const of = (v: RouteView) => Object.fromEntries(v.stops.find((s) => s.id === stop.id)!.stays.map((s) => [s.hotel.name, s.status]));

    await expectParity(() => ({ kind: "setStay", stopId: stop.id, hotel: courtyard, status: "shortlist" }));
    await expectParity(() => ({ kind: "setStay", stopId: stop.id, hotel: hostel, status: "chosen", rooms: 2 }));
    // Booked for the Stop's dates; the chosen hostel goes back to the shortlist.
    const booked = await expectParity(() => ({ kind: "setStay", stopId: stop.id, hotel: courtyard, status: "booked" }));
    expect(of(booked)).toMatchObject({ "Parity Courtyard": "booked", "Parity Hostel": "shortlist" });
    // Its own dates, a night short, and a free-cancel day: the Checks see the gap.
    const s = booked.stops.find((x) => x.id === stop.id)!;
    const night = new Date(Date.parse(`${s.arrive}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    await expectParity(() => ({ kind: "setStay", stopId: stop.id, hotel: courtyard, status: "booked", rooms: 1, dates: { arrive: night, depart: s.depart }, freeCancelUntil: "2027-02-01" }));
    // Booked again with nothing said: it keeps those dates and that day.
    const kept = await expectParity(() => ({ kind: "setStay", stopId: stop.id, hotel: courtyard, status: "booked" }));
    expect(kept.stops.find((x) => x.id === stop.id)!.stays.find((st) => st.hotel.id === courtyard.id)).toMatchObject({ arrive: night, freeCancelUntil: "2027-02-01" });
    // The hostel is booked instead: the courtyard loses its dates with its place.
    const swapped = await expectParity(() => ({ kind: "setStay", stopId: stop.id, hotel: hostel, status: "booked", freeCancelUntil: null }));
    expect(of(swapped)).toMatchObject({ "Parity Courtyard": "shortlist", "Parity Hostel": "booked" });
    await expectParity(() => ({ kind: "setStay", stopId: stop.id, hotel: hostel, status: "chosen" }));
    await expectParity(() => ({ kind: "removeStay", stopId: stop.id, hotelId: hostel.id }));
    const cleared = await expectParity(() => ({ kind: "removeStay", stopId: stop.id, hotelId: courtyard.id }));
    expect(of(cleared)).not.toHaveProperty("Parity Courtyard");
  });

  it("adds a Stop in a country the Route already visits, with a trade of nights", async () => {
    const view = await get();
    const there = new Set(view.stops.map((s) => s.city.code));
    const countries = new Set(view.stops.map((s) => s.country.iso));
    const cities = (await Promise.all(["a", "e", "o", "u"].map(async (q) => (await editor.api.get<City[]>(`/cities?q=${q}&limit=50`)).body))).flat();
    const city = cities.find((c) => !there.has(c.code) && countries.has(c.countryIso))!;
    expect(city).toBeTruthy();
    const saved = await expectParity((v) => ({
      kind: "addStop",
      body: { cityCode: city.code, nights: 3, position: 2, arriveMode: "hsr", alsoNights: [{ stopId: v.stops[0]!.id, nights: v.stops[0]!.nights + 1 }] },
      city,
    }));
    expect(saved.stops[2]).toMatchObject({ city: { code: city.code }, nights: 3, arriveMode: "hsr" });
    // With the server's defaults: two nights, by air, at the end.
    const appended = await expectParity(() => ({ kind: "addStop", body: { cityCode: city.code }, city }));
    expect(appended.stops.at(-1)).toMatchObject({ city: { code: city.code }, nights: 2, arriveMode: "flight" });
    await expectParity((v) => ({ kind: "deleteStop", stopId: v.stops.at(-1)!.id }));
  });

  it("adds a Stop in a country new to the Route: everything but that country's own rules, which only the server has", async () => {
    const before = await get();
    const countries = new Set(before.stops.map((s) => s.country.iso));
    const cities = (await Promise.all(["a", "e", "o", "u"].map(async (q) => (await editor.api.get<City[]>(`/cities?q=${q}&limit=50`)).body))).flat();
    const city = cities.find((c) => !countries.has(c.countryIso))!;
    expect(city).toBeTruthy();
    const edit: RouteEdit = { kind: "addStop", body: { cityCode: city.code, nights: 2 }, city };
    const raw = applyEdit(before, edit);
    const saved = await send(before, edit);
    const preview = named(raw, before, saved);
    const dates = (v: RouteView) => v.stops.map((s) => [s.id, s.city.code, s.order, s.arrive, s.depart, s.nights, s.arriveMode]);
    expect(dates(preview)).toEqual(dates(saved));
    expect(preview.checks.returnDate).toBe(saved.checks.returnDate);
    expect(preview.checks.totalNights).toBe(saved.checks.totalNights);
    expect(preview.budget).toEqual(saved.budget);
    expect(preview.stops.at(-1)!.country).toMatchObject({ iso: saved.stops.at(-1)!.country.iso, name: saved.stops.at(-1)!.country.name });
    await send(saved, { kind: "deleteStop", stopId: saved.stops.at(-1)!.id });
  });

  it("deletes a stop", async () => {
    await expectParity((v) => ({ kind: "deleteStop", stopId: v.stops.at(-1)!.id }));
  });
});
