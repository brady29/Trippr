import type { Area, CopyShareResult, GalleryPage, LibraryActivity, PublicShare, RouteView, ShareState, ShareStatus, StopLibrary, TripDetail } from "@gadaboo/contracts";
import { addDays, daysBetween } from "@gadaboo/rules";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedDemoShare } from "../src/services/shares/demo";
import { client, signIn, startHarness, type Harness } from "./harness";

const TRIP = "asia-2027";
const MAIN = "route-main";
const SECRETS = {
  bookingRef: "SHAREREF-9917",
  seat: "SEAT-77Q",
  hotel: "Secret Hotel Myeongdong",
  note: "PRIVATE-NOTE door code 4417",
  arriveNote: "PRIVATE-ARRIVE gate B",
  comment: "PRIVATE-COMMENT about the bar",
  expense: "PRIVATE-EXPENSE omakase",
  url: "https://private.example/booking-confirmation/4417",
  inbox: "PRIVATE-INBOX confirmation",
};
const SLUG = /^[A-Za-z0-9_-]{10}$/;

/**
 * Every key the public share may have, object by object. Anything else in the response fails the test, so a field
 * added to routes later can't reach the public page without being added to the allow-list on purpose.
 */
const ALLOWED: Record<string, string[]> = {
  share: ["slug", "title", "routeName", "days", "nights", "cityCount", "countries", "stops", "estimate", "people", "listed", "copies", "sharedAt"],
  country: ["iso", "name"],
  stop: ["order", "nights", "dayOffset", "arriveMode", "city", "planned"],
  city: ["code", "name", "lat", "lon", "countryIso", "countryName", "cover"],
  plan: ["title", "day", "startTime", "durationMin", "cover"],
  cover: ["file", "url", "width", "height", "credit"],
  credit: ["author", "licence", "licenceUrl", "sourceUrl", "source"],
  estimate: ["perPersonCad", "lowCad", "highCad", "includesHomeFlights"],
};

const keysOf = (o: object) => Object.keys(o).sort();
const expectKeys = (o: object, kind: string) => expect(keysOf(o), kind).toEqual([...ALLOWED[kind]!].sort());

/** Walk the whole public view and check each object's keys and each value's type against the allow-list. */
function checkAllowList(view: PublicShare) {
  expectKeys(view, "share");
  expect(typeof view.slug).toBe("string");
  expect(typeof view.title).toBe("string");
  expect(typeof view.routeName).toBe("string");
  for (const n of [view.days, view.nights, view.cityCount, view.copies]) expect(Number.isInteger(n)).toBe(true);
  expect(typeof view.listed).toBe("boolean");
  expect(view.sharedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  expect(view.people === null || (Array.isArray(view.people) && view.people.every((p) => typeof p === "string"))).toBe(true);
  for (const c of view.countries) expectKeys(c, "country");
  expectKeys(view.estimate, "estimate");
  expect(view.estimate.includesHomeFlights).toBe(false);
  const checkCover = (cover: unknown) => {
    if (cover === null) return;
    expectKeys(cover as object, "cover");
    expectKeys((cover as { credit: object }).credit, "credit");
  };
  for (const s of view.stops) {
    expectKeys(s, "stop");
    expectKeys(s.city, "city");
    checkCover(s.city.cover);
    for (const p of s.planned) {
      expectKeys(p, "plan");
      checkCover(p.cover);
    }
  }
}

let h: Harness;
let anon: ReturnType<typeof client>;
let owner: Awaited<ReturnType<typeof signIn>>;
let editor: Awaited<ReturnType<typeof signIn>>;
let viewer: Awaited<ReturnType<typeof signIn>>;
let copier: Awaited<ReturnType<typeof signIn>>;
let slug = "";
let skyId = "";
let seoulStopId = "";
let tripStart = "";

async function invite(role: "editor" | "viewer", who: Awaited<ReturnType<typeof signIn>>) {
  const res = await owner.api.post(`/trips/${TRIP}/invites`, { role });
  await who.api.post(`/invites/${res.body.token}/accept`);
}

beforeAll(async () => {
  h = await startHarness({ env: { SHARES: "on", PUBLIC_WEB_URL: "https://gadaboo.test" } });
  anon = client(h.app);
  owner = await signIn(h.app, "Ada Lovelace");
  editor = await signIn(h.app, "Grace Hopper");
  viewer = await signIn(h.app, "Katherine Johnson");
  copier = await signIn(h.app, "Copy Cat");
  await owner.api.post(`/invites/${h.ownerInvite}/accept`);
  await invite("editor", editor);
  await invite("viewer", viewer);

  // Everything private a trip can hold, on the route that gets shared.
  let view = (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body;
  tripStart = view.trip.startDate;
  const seoul = view.stops.find((s) => s.city.code === "SEL")!;
  seoulStopId = seoul.id;
  let res = await owner.api.post<RouteView>(`/stops/${seoul.id}/legs`, {
    mode: "flight",
    from: { kind: "airport", id: "YYZ" },
    to: { kind: "airport", id: "ICN" },
    operator: "Air Canada",
    number: "AC 1",
    departAt: `${addDays(seoul.arrive, -1)}T13:00-04:00`,
    arriveAt: `${seoul.arrive}T15:30+09:00`,
    priceCad: 1987,
    status: "booked",
    bookingRef: SECRETS.bookingRef,
    seat: SECRETS.seat,
    version: view.route.version,
  });
  expect(res.status).toBe(201);
  view = res.body;
  const area = await owner.api.post<{ id: string }>("/areas", { tripId: TRIP, cityCode: "SEL", name: "Myeongdong test area", note: "PRIVATE area note" });
  expect(area.status).toBe(201);
  const hotel = await owner.api.post<{ id: string }>("/hotels", { tripId: TRIP, areaId: area.body.id, name: SECRETS.hotel, priceCadPerNight: 321, sleeps: 2 });
  res = await owner.api.put<RouteView>(`/stops/${seoul.id}/stays/${hotel.body.id}`, { status: "booked", version: view.route.version });
  expect(res.status).toBe(200);
  view = res.body;
  res = await owner.api.patch<RouteView>(`/stops/${seoul.id}`, { notes: SECRETS.note, arriveNote: SECRETS.arriveNote, stayCadPerNight: 77, version: view.route.version });
  expect(res.status).toBe(200);

  // A hand-written idea with a price, a source link and a fixed date, planned on day 2; voted on and commented on.
  const sky = await owner.api.post<{ id: string }>("/activities", {
    tripId: TRIP,
    cityCode: "SEL",
    title: "N Seoul Tower at sunset",
    tags: ["view"],
    when: { on: addDays(seoul.arrive, 1) },
    url: SECRETS.url,
    costCad: 4321,
  });
  skyId = sky.body.id;
  expect((await owner.api.put(`/stops/${seoul.id}/plans/${skyId}`, { day: 2, startTime: "18:30", durationMin: 90 })).status).toBe(200);
  await owner.api.put(`/activities/${skyId}/vote`, { value: 1 });
  await editor.api.post(`/activities/${skyId}/comments`, { text: SECRETS.comment });

  // A catalogue place planned in Chiang Mai: catalogue places are shared between trips, so a copy plans the same one.
  await h.db.query("MATCH (a:Activity {id: 'act-cnx-doi-suthep'}) SET a.catalogue = true, a.listed = true");
  // A cover photo on Seoul, with a field that isn't part of a cover.
  const cover = {
    file: "N Seoul Tower 2023.jpg",
    url: null,
    width: 4000,
    height: 3000,
    credit: { author: "Someone", licence: "CC BY-SA 4.0", licenceUrl: "https://creativecommons.org/licenses/by-sa/4.0/", sourceUrl: "https://commons.wikimedia.org/wiki/File:N_Seoul_Tower_2023.jpg", source: "Wikimedia Commons", uploaderEmail: "x@example.com" },
    internal: "PRIVATE-COVER-FIELD",
  };
  await h.db.query("MATCH (c:City {code: 'SEL'}) SET c.cover = $cover", { cover: JSON.stringify(cover) });

  const spent = await owner.api.post(`/trips/${TRIP}/expenses`, {
    title: SECRETS.expense,
    amount: 300,
    currency: "CAD",
    paidBy: owner.id,
    date: seoul.arrive,
    category: "food",
    split: { mode: "equal", people: [owner.id, editor.id] },
  });
  expect(spent.status).toBe(201);
  await owner.api.post(`/trips/${TRIP}/inbox`, { text: SECRETS.inbox });
});

afterAll(async () => {
  await h?.close();
});

describe("making a share link", () => {
  it("shows the link to the group, but only the owner can manage it", async () => {
    const asViewer = await viewer.api.get<ShareState>(`/routes/${MAIN}/share`);
    expect(asViewer.status).toBe(200);
    expect(asViewer.body).toEqual({ share: null, canManage: false, enabled: true });
    expect((await owner.api.get<ShareState>(`/routes/${MAIN}/share`)).body.canManage).toBe(true);
    expect((await anon.get(`/routes/${MAIN}/share`)).status).toBe(401);
    expect((await copier.api.get(`/routes/${MAIN}/share`)).status).toBe(404);
    expect((await viewer.api.post(`/routes/${MAIN}/share`, {})).status).toBe(403);
    expect((await editor.api.post(`/routes/${MAIN}/share`, {})).status).toBe(403);
    expect((await editor.api.del(`/routes/${MAIN}/share`)).status).toBe(403);
    expect((await copier.api.post(`/routes/${MAIN}/share`, {})).status).toBe(404);
  });

  it("makes a 10-character slug with names hidden and unlisted, and changes settings on the same link", async () => {
    const made = await owner.api.post<ShareStatus>(`/routes/${MAIN}/share`, {});
    expect(made.status).toBe(201);
    expect(made.body.slug).toMatch(SLUG);
    expect(made.body).toMatchObject({ url: `https://gadaboo.test/t/${made.body.slug}`, showNames: false, listed: false, views: 0, copies: 0 });
    slug = made.body.slug;

    const again = await owner.api.post<ShareStatus>(`/routes/${MAIN}/share`, { showNames: true });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ slug, showNames: true, listed: false });
    expect((await viewer.api.get<ShareState>(`/routes/${MAIN}/share`)).body.share?.slug).toBe(slug);
    expect((await owner.api.post(`/routes/${MAIN}/share`, { showNames: "yes" })).status).toBe(400);
    expect((await owner.api.post(`/routes/${MAIN}/share`, { bookingRefs: true })).status).toBe(400);
  });

  it("is read-only for the demo account", async () => {
    const demo = await client(h.app).post<{ token: string }>("/auth/demo");
    const api = client(h.app, demo.body.token);
    // The demo opens only its own trip, and can't share it.
    expect((await api.get<ShareState>(`/routes/demo-route-main/share`)).body.canManage).toBe(false);
    expect((await api.post(`/routes/demo-route-main/share`, {})).status).toBe(403);
    expect((await api.post(`/shares/${slug}/copy`, { startDate: "2028-01-01" })).status).toBe(403);
  });
});

describe("the public page", () => {
  it("opens without signing in and has only allow-listed fields", async () => {
    const res = await anon.get<PublicShare>(`/shares/${slug}`);
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    const view = res.body;
    checkAllowList(view);
    const main = (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body;
    expect(view).toMatchObject({ slug, title: "Sample trip: East Asia", routeName: main.route.name, nights: main.checks.totalNights, days: main.checks.totalNights + 1 });
    expect(view.stops.map((s) => s.city.code)).toEqual(main.stops.map((s) => s.city.code));
    expect(view.stops.map((s) => s.nights)).toEqual(main.stops.map((s) => s.nights));
    expect(view.stops.map((s) => s.arriveMode)).toEqual(main.stops.map((s) => s.arriveMode));
    expect(view.stops.map((s) => s.dayOffset)).toEqual(main.stops.map((s) => daysBetween(main.trip.startDate, s.arrive)));
    expect(view.cityCount).toBe(new Set(main.stops.map((s) => s.city.code)).size);
    const seoul = view.stops.find((s) => s.city.code === "SEL")!;
    expect(seoul.city.cover).toMatchObject({ file: "N Seoul Tower 2023.jpg", credit: { author: "Someone", source: "Wikimedia Commons" } });
    expect(seoul.planned.find((p) => p.title === "N Seoul Tower at sunset")).toEqual({ title: "N Seoul Tower at sunset", day: 2, startTime: "18:30", durationMin: 90, cover: null });
    expect(view.estimate.perPersonCad).toBeGreaterThan(0);
    expect(view.estimate.lowCad).toBeLessThanOrEqual(view.estimate.perPersonCad);
  });

  it("never sends bookings, prices paid, notes, expenses, the inbox, comments, emails or ids", async () => {
    const res = await anon.get<PublicShare>(`/shares/${slug}`);
    const text = res.text;
    for (const secret of Object.values(SECRETS)) expect(text).not.toContain(secret);
    for (const word of ["PRIVATE", "Toronto", "@", "uploaderEmail", "internal", "bookingRef", "seat", "priceCad", "costCad", "stays", "legs", "notes", "votes"]) {
      expect(text).not.toContain(word);
    }
    // No ids of any kind: not the trip, route, stops, activities or people.
    for (const id of [TRIP, MAIN, seoulStopId, skyId, "act-cnx-doi-suthep", owner.id, editor.id]) expect(text).not.toContain(id);
    // The modelled estimate ignores the booked $1987 flight and the $321 hotel: the same as an unbooked copy's.
    expect(text).not.toContain("1987");
  });

  it("shows names as first name and initial only when the owner says so", async () => {
    let view = (await anon.get<PublicShare>(`/shares/${slug}`)).body;
    expect([...view.people!].sort()).toEqual(["Ada L.", "Grace H.", "Katherine J."]);
    expect(JSON.stringify(view)).not.toContain("Lovelace");
    await owner.api.post(`/routes/${MAIN}/share`, { showNames: false });
    view = (await anon.get<PublicShare>(`/shares/${slug}`)).body;
    expect(view.people).toBeNull();
  });

  it("counts views, except for the preview image", async () => {
    const before = (await owner.api.get<ShareState>(`/routes/${MAIN}/share`)).body.share!.views;
    await anon.get(`/shares/${slug}`);
    await anon.get(`/shares/${slug}?count=0`);
    await anon.get(`/shares/${slug}`);
    expect((await owner.api.get<ShareState>(`/routes/${MAIN}/share`)).body.share!.views).toBe(before + 2);
  });

  it("answers a made-up or malformed slug with a plain 404", async () => {
    expect((await anon.get("/shares/abcdefghij")).status).toBe(404);
    expect((await anon.get("/shares/short")).status).toBe(404);
    expect((await anon.get("/shares/abcdefghij<script>")).status).toBe(404);
  });
});

describe("copy to my trips", () => {
  let copy: CopyShareResult;
  const START = "2028-03-01";

  it("needs a sign-in and a real start date", async () => {
    expect((await anon.post(`/shares/${slug}/copy`, { startDate: START })).status).toBe(401);
    expect((await copier.api.post(`/shares/${slug}/copy`, {})).status).toBe(400);
    expect((await copier.api.post(`/shares/${slug}/copy`, { startDate: "2028-02-30" })).status).toBe(400);
    expect((await copier.api.post(`/shares/abcdefghij/copy`, { startDate: START })).status).toBe(404);
  });

  it("makes a new trip owned by the copier, on their dates", async () => {
    const res = await copier.api.post<CopyShareResult>(`/shares/${slug}/copy`, { startDate: START });
    expect(res.status).toBe(201);
    copy = res.body;
    expect(copy.tripId).not.toBe(TRIP);
    const detail = (await copier.api.get<TripDetail>(`/trips/${copy.tripId}`)).body;
    expect(detail.role).toBe("owner");
    expect(detail.members.map((m) => m.name)).toEqual(["Copy Cat"]);
    expect(detail.trip).toMatchObject({ name: "Sample trip: East Asia", startDate: START });
    expect(detail.trip.homeCity ?? null).toBeNull();
    expect(detail.routes).toHaveLength(1);
    // The original's people can't see the copy, and the copier still can't see the original.
    expect((await owner.api.get(`/trips/${copy.tripId}`)).status).toBe(404);
    expect((await copier.api.get(`/trips/${TRIP}`)).status).toBe(404);
  });

  it("copies stops, nights and arrive modes, moved to the new start, without tickets, hotels or notes", async () => {
    const main = (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body;
    const view = (await copier.api.get<RouteView>(`/routes/${copy.routeId}`)).body;
    expect(view.route.name).toBe(main.route.name);
    expect(view.stops.map((s) => [s.city.code, s.nights, s.arriveMode])).toEqual(main.stops.map((s) => [s.city.code, s.nights, s.arriveMode]));
    expect(view.stops[0]!.arrive).toBe(START);
    const shift = daysBetween(main.trip.startDate, START);
    expect(view.stops.map((s) => s.arrive)).toEqual(main.stops.map((s) => addDays(s.arrive, shift)));
    for (const s of view.stops) {
      expect(s.legs).toEqual([]);
      expect(s.stays).toEqual([]);
      expect(s.notes ?? null).toBeNull();
      expect(s.arriveNote ?? null).toBeNull();
      expect(s.stayCadPerNight ?? null).toBeNull();
    }
    expect(view.homeLegs).toEqual([]);
    // Nothing booked or entered comes along: only the catalogue place's own listed price ($2) is known.
    expect(view.budget.perPerson).toMatchObject({ stay: 0, travel: 0, activities: 2 });
    expect(JSON.stringify(view)).not.toContain(SECRETS.bookingRef);
  });

  it("plans the group's ideas as new ideas on the same day, with fixed dates moved, and no votes or comments", async () => {
    const view = (await copier.api.get<RouteView>(`/routes/${copy.routeId}`)).body;
    const seoul = view.stops.find((s) => s.city.code === "SEL")!;
    const sky = seoul.planned.find((p) => p.title === "N Seoul Tower at sunset")!;
    expect(sky).toBeDefined();
    expect(sky.id).not.toBe(skyId);
    expect(sky).toMatchObject({ day: 2, startTime: "18:30", durationMin: 90 });
    expect(sky.when).toEqual({ on: addDays(seoul.arrive, 1) });
    expect(sky.costCad ?? null).toBeNull();

    const library = (await copier.api.get<StopLibrary[]>(`/routes/${copy.routeId}/library`)).body;
    const idea = library.find((l) => l.stopId === seoul.id)!.activities.find((a) => a.id === sky.id)!;
    expect(idea).toMatchObject({ votes: 0, commentCount: 0, url: null, costCad: null, tags: ["view"] });
    expect((await copier.api.get<unknown[]>(`/activities/${sky.id}/comments`)).body).toEqual([]);

    // The seeded ideas come along too, each planned at its stop.
    const main = (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body;
    expect(view.stops.map((s) => s.planned.map((p) => p.title).sort())).toEqual(main.stops.map((s) => s.planned.map((p) => p.title).sort()));
    // The catalogue place is the same place, now in the copier's library too; the original's ideas are untouched.
    const chiangMai = view.stops.find((s) => s.city.code === "CNX")!;
    expect(chiangMai.planned.map((p) => p.id)).toContain("act-cnx-doi-suthep");
    const original = (await owner.api.get<LibraryActivity[]>(`/trips/${TRIP}/activities`)).body.find((a) => a.id === skyId);
    expect(original).toMatchObject({ costCad: 4321, url: SECRETS.url, votes: 1, commentCount: 1 });
  });

  it("copies the areas to stay in, without the group's notes or hotels", async () => {
    const areas = (await copier.api.get<Area[]>(`/cities/SEL/areas?tripId=${copy.tripId}`)).body;
    const mine = areas.find((a) => a.name === "Myeongdong test area")!;
    expect(mine).toBeDefined();
    expect(mine.note ?? null).toBeNull();
    expect(mine.hotelCount ?? 0).toBe(0);
    // Gadaboo's own suggested areas keep their notes.
    const original = (await owner.api.get<Area[]>(`/cities/SEL/areas?tripId=${TRIP}`)).body;
    expect(areas.length).toBe(original.length);
    const hotels = (await copier.api.get<{ name: string }[]>(`/trips/${copy.tripId}/hotels`)).body;
    expect(hotels.map((x) => x.name)).not.toContain(SECRETS.hotel);
    const ledger = (await copier.api.get<{ items: unknown[] }>(`/trips/${copy.tripId}/expenses`)).body;
    expect(JSON.stringify(ledger)).not.toContain(SECRETS.expense);
  });

  it("counts the copy for the owner", async () => {
    const share = (await owner.api.get<ShareState>(`/routes/${MAIN}/share`)).body.share!;
    expect(share.copies).toBe(1);
    expect((await anon.get<PublicShare>(`/shares/${slug}`)).body.copies).toBe(1);
  });
});

describe("the gallery", () => {
  let other = "";

  it("lists only listed shares", async () => {
    const before = (await anon.get<GalleryPage>("/shares/popular")).body;
    expect(before.items.map((i) => i.slug)).not.toContain(slug);
    await owner.api.post(`/routes/${MAIN}/share`, { listed: true });
    const after = (await anon.get<GalleryPage>("/shares/popular")).body;
    const item = after.items.find((i) => i.slug === slug)!;
    expect(item).toMatchObject({ title: "Sample trip: East Asia", copies: 1, recentCopies: 1 });
    expect(item.cities[0]).toBe("Seoul");
    expect(item.cover?.file).toBe("N Seoul Tower 2023.jpg");
    expect(after.countries.map((c) => c.iso)).toContain("KR");
    expect((await anon.get<PublicShare>(`/shares/${slug}`)).body.listed).toBe(true);
  });

  it("puts the most copied in the last 90 days first, and filters by country and length", async () => {
    // A short Japan-only trip of the copier's own, shared, listed and copied twice.
    const trip = await copier.api.post<{ id: string; routeId: string }>("/trips", { name: "Japan week", startDate: "2028-04-01" });
    let view = (await copier.api.get<RouteView>(`/routes/${trip.body.routeId}`)).body;
    view = (await copier.api.post<RouteView>(`/routes/${trip.body.routeId}/stops`, { cityCode: "TYO", nights: 3, arriveMode: "flight", version: view.route.version })).body;
    const added = await copier.api.post<RouteView>(`/routes/${trip.body.routeId}/stops`, { cityCode: "OSA", nights: 3, arriveMode: "hsr", version: view.route.version });
    expect(added.status).toBe(201);
    other = (await copier.api.post<ShareStatus>(`/routes/${trip.body.routeId}/share`, { listed: true })).body.slug;
    for (const who of [owner, editor]) expect((await who.api.post(`/shares/${other}/copy`, { startDate: "2028-05-01" })).status).toBe(201);

    // Copies older than 90 days don't count towards the order.
    await h.db.query("MATCH (s:Share {slug: $slug}) SET s.recentCopies = ['2020-01-01T00:00:00.000Z'] + s.recentCopies", { slug: other });

    const all = (await anon.get<GalleryPage>("/shares/popular")).body;
    expect(all.items.map((i) => i.slug).slice(0, 2)).toEqual([other, slug]);
    expect(all.items[0]).toMatchObject({ title: "Japan week", nights: 6, days: 7, copies: 2, recentCopies: 2, cities: ["Tokyo", "Osaka"] });

    const thailand = (await anon.get<GalleryPage>("/shares/popular?country=th")).body;
    expect(thailand.items.map((i) => i.slug)).toEqual([slug]);
    const short = (await anon.get<GalleryPage>("/shares/popular?length=short")).body;
    expect(short.items.map((i) => i.slug)).toEqual([other]);
    const long = (await anon.get<GalleryPage>("/shares/popular?length=long")).body;
    expect(long.items.map((i) => i.slug)).toEqual([slug]);
    expect((await anon.get("/shares/popular?length=forever")).status).toBe(400);
    expect((await anon.get<GalleryPage>("/shares/popular?limit=1")).body.items).toHaveLength(1);
  });
});

describe("copying as a guest", () => {
  it("lets someone signed out start a guest and copy straight away, up to the guest trip limit", async () => {
    // The share page's "Copy to my trips" starts a guest (POST /auth/guest) for a visitor who isn't signed in.
    const started = await h.app.inject({ method: "POST", url: "/auth/guest", payload: {}, remoteAddress: "10.20.30.40" });
    expect(started.statusCode).toBe(200);
    const guest = client(h.app, (started.json() as { token: string }).token);
    const before = (await anon.get<PublicShare>(`/shares/${slug}`)).body.copies;

    const made = await guest.post<CopyShareResult>(`/shares/${slug}/copy`, { startDate: "2028-06-01" });
    expect(made.status).toBe(201);
    const detail = (await guest.get<TripDetail>(`/trips/${made.body.tripId}`)).body;
    expect(detail.role).toBe("owner");
    expect(detail.trip).toMatchObject({ name: "Sample trip: East Asia", startDate: "2028-06-01" });
    expect((await guest.get<RouteView>(`/routes/${made.body.routeId}`)).body.stops.length).toBeGreaterThan(0);
    expect((await anon.get<PublicShare>(`/shares/${slug}`)).body.copies).toBe(before + 1);

    // A guest owns at most two trips; the third copy asks them to sign up.
    expect((await guest.post(`/shares/${slug}/copy`, { startDate: "2028-07-01" })).status).toBe(201);
    const third = await guest.post(`/shares/${slug}/copy`, { startDate: "2028-08-01" });
    expect(third.status).toBe(403);
    expect(third.body.error.code).toBe("sign_up_needed");
  });
});

describe("revoking", () => {
  it("turns the page into 'not shared any more', stops copies, and a new link gets a new slug", async () => {
    expect((await owner.api.del(`/routes/${MAIN}/share`)).status).toBe(204);
    const gone = await anon.get(`/shares/${slug}`);
    expect(gone.status).toBe(410);
    expect(gone.body.error.message).toBe("This trip isn't shared any more");
    expect((await copier.api.post(`/shares/${slug}/copy`, { startDate: "2028-03-01" })).status).toBe(410);
    expect((await owner.api.get<ShareState>(`/routes/${MAIN}/share`)).body.share).toBeNull();
    expect((await anon.get<GalleryPage>("/shares/popular")).body.items.map((i) => i.slug)).not.toContain(slug);

    const fresh = await owner.api.post<ShareStatus>(`/routes/${MAIN}/share`, {});
    expect(fresh.status).toBe(201);
    expect(fresh.body.slug).not.toBe(slug);
    expect(fresh.body).toMatchObject({ copies: 0, listed: false, showNames: false });
    expect((await anon.get(`/shares/${slug}`)).status).toBe(410);
    expect((await anon.get(`/shares/${fresh.body.slug}`)).status).toBe(200);
  });

  it("treats a share whose route was deleted as gone", async () => {
    const extra = await owner.api.post<RouteView>(`/trips/${TRIP}/routes`, { fromRouteId: MAIN, name: "Doomed share" });
    const made = (await owner.api.post<ShareStatus>(`/routes/${extra.body.route.id}/share`, {})).body;
    expect((await anon.get(`/shares/${made.slug}`)).status).toBe(200);
    expect((await owner.api.del(`/routes/${extra.body.route.id}`)).status).toBe(204);
    expect((await anon.get(`/shares/${made.slug}`)).status).toBe(410);
  });
});

describe("the demo share", () => {
  it("is a listed copy of the demo route with names hidden, made once", async () => {
    expect((await anon.get("/shares/demo")).status).toBe(404);
    const first = await seedDemoShare(h.db, { tripId: TRIP });
    expect((await anon.get<{ slug: string }>("/shares/demo")).body).toEqual({ slug: first!.slug });
    expect(first?.created).toBe(true);
    expect(first!.slug).toMatch(SLUG);
    const again = await seedDemoShare(h.db, { tripId: TRIP });
    expect(again).toEqual({ slug: first!.slug, created: false });

    const res = await anon.get<PublicShare>(`/shares/${first!.slug}`);
    expect(res.status).toBe(200);
    checkAllowList(res.body);
    expect(res.body).toMatchObject({ title: "Sample trip: East Asia", listed: true, people: null });
    for (const secret of Object.values(SECRETS)) expect(res.text).not.toContain(secret);
    expect((await anon.get<GalleryPage>("/shares/popular")).body.items.map((i) => i.slug)).toContain(first!.slug);
    // It is a copy: the trip itself is unchanged, and the demo sign-in still opens only the demo's own trip.
    const demo = await client(h.app).post<{ token: string }>("/auth/demo");
    expect(demo.status).toBe(200);
    const trips = (await client(h.app, demo.body.token).get<{ id: string }[]>("/trips")).body;
    expect(trips.map((t) => t.id)).toEqual(["demo-trip"]);
    expect(tripStart).toBe((await owner.api.get<TripDetail>(`/trips/${TRIP}`)).body.trip.startDate);
  });
});

describe("rate limits and the switch", () => {
  let off: Harness;
  beforeAll(async () => {
    off = await startHarness({ env: { RATE_LIMIT_PER_MINUTE: "200", RATE_LIMIT_PUBLIC_PER_MINUTE: "1" } });
  });
  afterAll(async () => off?.close());

  it("is off unless SHARES=on", async () => {
    const boss = await signIn(off.app, "Switch Owner");
    await boss.api.post(`/invites/${off.ownerInvite}/accept`);
    expect((await boss.api.get<ShareState>(`/routes/${MAIN}/share`)).body).toMatchObject({ share: null, enabled: false });
    const made = await boss.api.post(`/routes/${MAIN}/share`, {});
    expect(made.status).toBe(503);
    expect(made.body.error.code).toBe("unavailable");
    expect((await client(off.app).get<GalleryPage>("/shares/popular")).body).toEqual({ items: [], countries: [] });
    expect((await client(off.app).get("/shares/abcdefghij")).status).toBe(404);
  });

  it("limits each share page, and copies per address", async () => {
    const hit = (path: string) => off.app.inject({ method: "GET", url: path, headers: { "x-forwarded-for": "198.51.100.9" } });
    // 6 a minute per page with the public limit at 1; other pages from the same (shared) address are unaffected.
    for (let i = 0; i < 6; i++) expect((await hit("/shares/aaaaaaaaaa")).statusCode).not.toBe(429);
    const limited = await hit("/shares/aaaaaaaaaa");
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
    expect((await hit("/shares/bbbbbbbbbb")).statusCode).not.toBe(429);
    const copy = () => off.app.inject({ method: "POST", url: "/shares/aaaaaaaaaa/copy", payload: { startDate: "2028-01-01" }, headers: { "x-forwarded-for": "198.51.100.10" } });
    expect((await copy()).statusCode).not.toBe(429);
    expect((await copy()).statusCode).toBe(429);
  });
});
