import type { LibraryActivity, RouteView } from "@gadaboo/contracts";
import { addDays } from "@gadaboo/rules";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_USER_ID } from "../src/demo";
import { isSameIdea, MemberActionError, type MemberSession } from "../src/services/members";
import { client, signIn, startHarness, type Harness } from "./harness";

const TRIP = "asia-2027";
const MAIN = "route-main";

let h: Harness;
let owner: Awaited<ReturnType<typeof signIn>>;
let editor: Awaited<ReturnType<typeof signIn>>;
let viewer: Awaited<ReturnType<typeof signIn>>;
let asOwner: MemberSession;

const route = async () => (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body;
const ideas = async () => (await owner.api.get<LibraryActivity[]>(`/trips/${TRIP}/activities`)).body;
const idea = async (id: string) => (await ideas()).find((a) => a.id === id)!;
/** The refusal a member action failed with. */
const refusal = (work: Promise<unknown>) => work.then(() => null, (e: unknown) => e as MemberActionError);

/** Listens to the trip's live changes, as a browser would. */
function listen(tripId: string) {
  const changes: { kind: string }[] = [];
  const stop = h.live.connect(tripId, { id: "listener", name: "Listener" }, {
    write(chunk) {
      const event = /^event: (.+)$/m.exec(chunk)?.[1];
      const data = /^data: (.+)$/m.exec(chunk)?.[1];
      if (event === "change" && data) changes.push(JSON.parse(data));
    },
    end() {},
  }, { silent: true });
  return { changes, stop };
}

beforeAll(async () => {
  h = await startHarness();
  owner = await signIn(h.app, "Members Owner");
  editor = await signIn(h.app, "Members Editor");
  viewer = await signIn(h.app, "Members Viewer");
  await owner.api.post(`/invites/${h.ownerInvite}/accept`);
  const asEditor = await owner.api.post(`/trips/${TRIP}/invites`, { role: "editor" });
  await editor.api.post(`/invites/${asEditor.body.token}/accept`);
  const asViewer = await owner.api.post(`/trips/${TRIP}/invites`, { role: "viewer" });
  await viewer.api.post(`/invites/${asViewer.body.token}/accept`);
  asOwner = await h.members.as({ id: owner.id, name: "Members Owner" });
});

afterAll(async () => {
  await h?.close();
});

describe("member actions: versions", () => {
  it("refuses a write pinned to an old version once another member has edited, and writes nothing", async () => {
    const before = await route();
    const seoul = before.stops.find((s) => s.city.code === "SEL")!;
    // Another member edits by hand.
    expect((await editor.api.patch(`/stops/${seoul.id}`, { notes: "Edited by hand", version: before.route.version })).status).toBe(200);

    const stale = { version: before.route.version };
    const nights = await refusal(asOwner.setNights(seoul.id, seoul.nights + 2, stale));
    expect(nights).toBeInstanceOf(MemberActionError);
    expect(nights).toMatchObject({ kind: "conflict", status: 409 });
    expect((await refusal(asOwner.addStop(MAIN, { cityCode: "OSA", nights: 2 }, stale)))?.kind).toBe("conflict");
    const hotelsBefore = (await owner.api.get(`/trips/${TRIP}/hotels`)).body.length;
    const stay = await refusal(asOwner.setStay(seoul.id, { name: "Never Added Hotel", areaName: "Never Added Area" }, { status: "chosen" }, stale));
    expect(stay?.kind).toBe("conflict");

    const after = await route();
    expect(after.route.version).toBe(before.route.version + 1);
    expect(after.stops).toHaveLength(before.stops.length);
    expect(after.stops.find((s) => s.id === seoul.id)!.nights).toBe(seoul.nights);
    expect((await owner.api.get(`/trips/${TRIP}/hotels`)).body.length).toBe(hotelsBefore);
  });

  it("writes at the latest version, retrying once when someone else wrote first", async () => {
    const before = await route();
    const [a, b] = [before.stops.find((s) => s.city.code === "HKG")!, before.stops.find((s) => s.city.code === "CAN")!];
    const one = await asOwner.setNights(a.id, a.nights + 1, "latest");
    expect(one.version).toBe(before.route.version + 1);
    expect(one.view.stops.find((s) => s.id === a.id)!.nights).toBe(a.nights + 1);

    // Two at once read the same version; the one that loses the race retries and still lands.
    const asEditor = await h.members.as({ id: editor.id, name: "Members Editor" });
    const both = await Promise.all([asOwner.setNights(a.id, a.nights, "latest"), asEditor.setNights(b.id, b.nights + 1, "latest")]);
    // Each answer is the route as read after its write, which may already include the other write: on Neo4j both can
    // come back at the last version. Each landed once, so the route moved on by exactly two.
    for (const w of both) expect([before.route.version + 2, before.route.version + 3]).toContain(w.version);
    expect(Math.max(...both.map((w) => w.version))).toBe(before.route.version + 3);
    const after = await route();
    expect(after.route.version).toBe(before.route.version + 3);
    expect(after.stops.find((s) => s.id === a.id)!.nights).toBe(a.nights);
    expect(after.stops.find((s) => s.id === b.id)!.nights).toBe(b.nights + 1);
  });

  it("adds a stop right after the one named, or at the start", async () => {
    const before = await route();
    const beijing = before.stops.find((s) => s.city.code === "BJS")!;
    const added = await asOwner.addStop(MAIN, { cityCode: "SHA", nights: 2, after: beijing.id }, { version: before.route.version });
    expect(added.stop.city.code).toBe("SHA");
    expect(added.view.stops.findIndex((s) => s.id === added.stop.id)).toBe(before.stops.findIndex((s) => s.id === beijing.id) + 1);
    expect(added.version).toBe(before.route.version + 1);

    const first = await asOwner.addStop(MAIN, { cityCode: "SEL", nights: 1, after: "start" }, "latest");
    expect(first.view.stops[0]!.id).toBe(first.stop.id);
  });
});

describe("member actions: laying out a route", () => {
  const startDate = async () => (await route()).trip.startDate;

  it("lays the stops out in order, with their nights and how each is reached", async () => {
    const empty = await asOwner.createRoute(TRIP, { name: "Laid out" });
    const laid = await asOwner.layOut(
      empty.route.id,
      {
        startDate: await startDate(),
        stops: [
          { cityCode: "TYO", nights: 3 },
          { cityCode: "UKY", nights: 2, arriveMode: "hsr" },
          { cityCode: "OSA", nights: 4, arriveMode: "train" },
        ],
      },
      "latest",
    );
    expect(laid.view.stops.map((s) => [s.city.code, s.nights, s.arriveMode])).toEqual([
      ["TYO", 3, "flight"],
      ["UKY", 2, "hsr"],
      ["OSA", 4, "train"],
    ]);
    expect(laid.stopIds).toEqual(laid.view.stops.map((s) => s.id));
    expect(laid.version).toBe(empty.route.version + 3);
  });

  it("refuses a route that already has stops, and one whose trip now starts another day", async () => {
    const before = await route();
    const busy = await refusal(asOwner.layOut(MAIN, { startDate: before.trip.startDate, stops: [{ cityCode: "TYO", nights: 1 }] }, "latest"));
    expect(busy).toMatchObject({ kind: "conflict", message: "That route already has stops" });
    const empty = await asOwner.createRoute(TRIP, { name: "Wrong start" });
    const moved = await refusal(asOwner.layOut(empty.route.id, { startDate: "1999-01-01", stops: [{ cityCode: "TYO", nights: 1 }] }, "latest"));
    expect(moved?.kind).toBe("conflict");
    expect((await route()).stops).toHaveLength(before.stops.length);
    expect((await asOwner.route(empty.route.id)).stops).toEqual([]);
  });

  it("plans each stop's must-dos on their day once the stops are in, and lists one it couldn't add", async () => {
    const empty = await asOwner.createRoute(TRIP, { name: "With must-dos" });
    const start = await startDate();
    const lanterns = { cityCode: "UKY", title: "Gion lantern walk", from: addDays(start, 3), to: addDays(start, 3) };
    const untitled = { cityCode: "UKY", title: "", from: addDays(start, 3), to: addDays(start, 3) };
    const laid = await asOwner.layOut(
      empty.route.id,
      {
        startDate: start,
        stops: [
          { cityCode: "TYO", nights: 2 },
          { cityCode: "UKY", nights: 3, arriveMode: "hsr", mustDos: [lanterns, untitled] },
        ],
      },
      "latest",
    );
    // Kyoto starts on day 3 of the trip, so the walk falls on the stop's second day.
    expect(laid.mustDos.placed).toEqual([{ mustDo: lanterns, activityId: expect.any(String), stopId: laid.stopIds[1], day: 2 }]);
    expect(laid.mustDos.failed.map((f) => f.mustDo)).toEqual([untitled]);
    expect(laid.mustDos.failed[0]!.error).toBeInstanceOf(MemberActionError);
    expect(laid.view.stops[1]!.planned.map((p) => [p.title, p.day])).toEqual([["Gion lantern walk", 2]]);
    expect(laid.version).toBe(laid.view.route.version);
    expect((await idea(laid.mustDos.placed[0]!.activityId)).tags).toContain("must-do");
  });

  it("tells the trip once, however many stops it writes", async () => {
    const empty = await asOwner.createRoute(TRIP, { name: "One update" });
    const live = listen(TRIP);
    await asOwner.layOut(
      empty.route.id,
      {
        startDate: await startDate(),
        stops: [
          { cityCode: "TYO", nights: 2 },
          { cityCode: "UKY", nights: 2 },
          { cityCode: "OSA", nights: 2 },
        ],
      },
      { version: empty.route.version },
    );
    live.stop();
    expect(live.changes).toEqual([{ kind: "route", routeId: empty.route.id, by: owner.id }]);
  });
});

describe("member actions: who may", () => {
  it("refuses a viewer with the route's own message, and creates nothing", async () => {
    const asViewer = await h.members.as({ id: viewer.id, name: "Members Viewer" });
    const refused = await refusal(asViewer.addIdea(TRIP, { cityCode: "TYO", title: "Viewer's idea" }));
    expect(refused).toMatchObject({ kind: "forbidden", message: "This needs the editor role on the trip" });
    expect((await ideas()).some((a) => a.title === "Viewer's idea")).toBe(false);
  });

  it("refuses the demo account", async () => {
    // The demo account is a viewer on the demo trip once someone opens the demo.
    expect((await client(h.app).post("/auth/demo")).status).toBe(200);
    const demo = await h.members.as({ id: DEMO_USER_ID, name: "Demo viewer" });
    const refused = await refusal(demo.addArea(TRIP, { cityCode: "TYO", name: "Demo area" }));
    expect(refused?.kind).toBe("forbidden");
    expect(refused?.message).toMatch(/read-only/);
    expect((await owner.api.get<{ name: string }[]>(`/cities/TYO/areas?tripId=${TRIP}`)).body.some((a) => a.name === "Demo area")).toBe(false);
  });

  it("turns a schema refusal into one sentence", async () => {
    const refused = await refusal(asOwner.addIdea(TRIP, { cityCode: "TYO", title: "x".repeat(200) }));
    expect(refused?.kind).toBe("invalid");
    expect(refused?.message).toMatch(/^Invalid request: title: .+\.$/);
  });
});

describe("member actions: Same idea", () => {
  it("compares titles across scripts, and an empty title matches nothing", () => {
    expect(isSameIdea({ title: "Kinkaku-ji!" }, { title: "kinkakuji" })).toBe(true);
    expect(isSameIdea({ title: "Café Ćevapi" }, { title: "cafe cevapi" })).toBe(true);
    expect(isSameIdea({ title: "金閣寺" }, { title: "銀閣寺" })).toBe(false);
    expect(isSameIdea({ title: "!!!" }, { title: "???" })).toBe(false);
  });

  it("finds an idea already in the city by its title", async () => {
    const first = await asOwner.addIdea(TRIP, { cityCode: "UKY", title: "Kinkaku-ji!" });
    expect(first.existed).toBe(false);
    const again = await asOwner.addIdea(TRIP, { cityCode: "UKY", title: "kinkakuji" });
    expect(again).toMatchObject({ existed: true, activityId: first.activityId, title: "Kinkaku-ji!", cityName: "Kyoto" });
    expect((await ideas()).filter((a) => a.cityCode === "UKY" && a.title.toLowerCase().startsWith("kinkaku-ji!"))).toHaveLength(1);
  });

  it("keeps two different titles in Japanese apart", async () => {
    const gold = await asOwner.addIdea(TRIP, { cityCode: "UKY", title: "金閣寺" });
    const silver = await asOwner.addIdea(TRIP, { cityCode: "UKY", title: "銀閣寺" });
    expect(gold.existed).toBe(false);
    expect(silver.existed).toBe(false);
    expect(silver.activityId).not.toBe(gold.activityId);
  });

  it("finds an idea by its link, and fills only the links it lacks", async () => {
    const link = "https://www.tiktok.com/@someone/video/123";
    const mine = (await owner.api.post<LibraryActivity>("/activities", { tripId: TRIP, cityCode: "OSA", title: "Dotonbori night walk", url: link, website: "https://my-note.example.com/" })).body;
    const found = { website: "https://dotonbori.example.jp/", ticketUrl: "https://dotonbori.example.jp/tickets", eventDate: "2027-05-20" };
    const again = await asOwner.addIdea(TRIP, { cityCode: "OSA", title: "Glico sign", url: link, found });
    expect(again).toMatchObject({ existed: true, activityId: mine.id });
    expect(await idea(mine.id)).toMatchObject({
      title: "Dotonbori night walk",
      website: "https://my-note.example.com/",
      ticketUrl: "https://dotonbori.example.jp/tickets",
      when: { on: "2027-05-20" },
    });
  });
});

describe("member actions: pins from a Found place", () => {
  const placed = { placeName: "Tokyo Tower", address: "4-2-8 Shibakoen, Minato, Tokyo", website: "https://www.tokyotower.co.jp/", lat: 35.6586, lon: 139.7454, placeStatus: "placed" as const, confidence: "high" as const };

  it("pins a confident find on a new idea, posts the note, and tells the trip once", async () => {
    const live = listen(TRIP);
    const added = await asOwner.addIdea(TRIP, { cityCode: "TYO", title: "Tokyo Tower at night", tags: ["view"], found: placed, note: "Lit up orange after dark." });
    live.stop();
    expect(added).toMatchObject({ existed: false, pin: "placed", cityName: "Tokyo" });
    expect(await idea(added.activityId)).toMatchObject({ lat: 35.6586, lon: 139.7454, placeStatus: "placed", website: "https://www.tokyotower.co.jp/" });
    const comments = (await owner.api.get<{ text: string }[]>(`/activities/${added.activityId}/comments`)).body;
    expect(comments.map((c) => c.text)).toEqual(["Lit up orange after dark."]);
    expect(live.changes.filter((c) => c.kind === "activities")).toHaveLength(1);
  });

  it("never moves a pin a person placed", async () => {
    const mine = (await owner.api.post<LibraryActivity>("/activities", { tripId: TRIP, cityCode: "TYO", title: "Hand placed tower" })).body;
    await owner.api.patch(`/activities/${mine.id}/place`, { lat: 35.7, lon: 139.75 });
    const again = await asOwner.addIdea(TRIP, { cityCode: "TYO", title: "Hand placed tower", found: placed });
    expect(again).toMatchObject({ existed: true, pin: null });
    expect(await idea(mine.id)).toMatchObject({ lat: 35.7, lon: 139.75, placeStatus: "manual", website: "https://www.tokyotower.co.jp/" });
  });

  it("replaces an existing pin only with a confident find", async () => {
    const added = await asOwner.addIdea(TRIP, { cityCode: "TYO", title: "Unsure ramen", found: { ...placed, lat: 35.69, lon: 139.7, placeStatus: "check" } });
    expect(added.pin).toBe("check");
    const unsure = await asOwner.fillIdea(TRIP, added.activityId, { ...placed, lat: 35.1, lon: 139.1, placeStatus: "check" });
    expect(unsure.pin).toBeNull();
    expect(await idea(added.activityId)).toMatchObject({ lat: 35.69, placeStatus: "check" });
    const sure = await asOwner.fillIdea(TRIP, added.activityId, placed);
    expect(sure.pin).toBe("placed");
    expect(await idea(added.activityId)).toMatchObject({ lat: 35.6586, placeStatus: "placed" });
  });
});

describe("member actions: route edits for change sets", () => {
  const leg = (number: string) => ({
    mode: "hsr" as const,
    from: { kind: "station" as const, id: "stn-guangzhou-south" },
    to: { kind: "station" as const, id: "stn-changsha-south" },
    number,
    status: "idea" as const,
  });

  it("patches a stop, sets several stops' nights and reorders, each at the version given", async () => {
    const before = await route();
    const [a, b] = [before.stops[0]!, before.stops[1]!];
    const patched = await asOwner.patchStop(a.id, { notes: "Bring cash", arriveNote: "Night flight" }, { version: before.route.version });
    expect(patched.view.stops.find((s) => s.id === a.id)).toMatchObject({ notes: "Bring cash", arriveNote: "Night flight", nights: a.nights });
    expect(patched.version).toBe(before.route.version + 1);

    const traded = await asOwner.setStopNights(MAIN, [{ stopId: a.id, nights: a.nights + 1 }, { stopId: b.id, nights: b.nights + 1 }], "latest");
    expect(traded.version).toBe(patched.version + 1);
    expect([a, b].map((s) => traded.view.stops.find((x) => x.id === s.id)!.nights)).toEqual([a.nights + 1, b.nights + 1]);

    const ids = traded.view.stops.map((s) => s.id);
    const swapped = [ids[1]!, ids[0]!, ...ids.slice(2)];
    expect((await asOwner.reorder(MAIN, swapped, "latest")).view.stops.map((s) => s.id)).toEqual(swapped);
    expect((await refusal(asOwner.reorder(MAIN, ids, { version: before.route.version })))?.kind).toBe("conflict");
    expect((await route()).stops.map((s) => s.id)).toEqual(swapped);
    await asOwner.reorder(MAIN, ids, "latest");
    await asOwner.setStopNights(MAIN, [{ stopId: a.id, nights: a.nights }, { stopId: b.id, nights: b.nights }], "latest");
  });

  it("adds a stop at a position and removes it again", async () => {
    const before = await route();
    const added = await asOwner.addStop(MAIN, { cityCode: "OSA", nights: 1, position: 1 }, "latest");
    expect(added.view.stops[1]!.id).toBe(added.stop.id);
    const stale = await refusal(asOwner.removeStop(added.stop.id, { version: before.route.version }));
    expect(stale?.kind).toBe("conflict");
    const removed = await asOwner.removeStop(added.stop.id, "latest");
    expect(removed.view.stops.map((s) => s.id)).toEqual(before.stops.map((s) => s.id));
    expect((await refusal(asOwner.removeStop(added.stop.id, "latest")))?.kind).toBe("gone");
  });

  it("adds a leg even next to the same one when asked, patches it, reads its private fields and removes it", async () => {
    const stop = (await route()).stops.find((s) => s.city.code === "CSX")!;
    const first = await asOwner.addLeg(stop.id, { ...leg("G999"), bookingRef: "REF-1" }, "latest");
    expect(first.existed).toBe(false);
    expect((await asOwner.addLeg(stop.id, leg("G999"), "latest")).existed).toBe(true);
    const twice = await asOwner.addLeg(stop.id, leg("G999"), "latest", { evenIfSame: true });
    expect(twice.existed).toBe(false);
    const [one, two] = twice.view.stops.find((s) => s.id === stop.id)!.legs.filter((l) => l.number === "G999");
    expect(two).toBeDefined();
    expect(await asOwner.legPrivate(one!.id)).toMatchObject({ bookingRef: "REF-1" });

    const patched = await asOwner.patchLeg(stop.id, one!.id, { operator: "CR", priceCad: 55 }, "latest");
    expect(patched.view.stops.find((s) => s.id === stop.id)!.legs.find((l) => l.id === one!.id)).toMatchObject({ operator: "CR", priceCad: 55, number: "G999" });
    // A leg must be where the caller says it is.
    expect(await refusal(asOwner.patchLeg({ home: MAIN }, one!.id, { operator: "X" }, "latest"))).toMatchObject({ kind: "not_found", message: "That leg is no longer on the route." });

    await asOwner.removeLeg(stop.id, one!.id, "latest");
    const after = await asOwner.removeLeg(stop.id, two!.id, "latest");
    expect(after.view.stops.find((s) => s.id === stop.id)!.legs.some((l) => l.number === "G999")).toBe(false);
    expect((await refusal(asOwner.removeLeg(stop.id, two!.id, "latest")))?.kind).toBe("not_found");
  });

  it("puts a known hotel on a stop and unplans an idea", async () => {
    const view = await route();
    const stop = view.stops.find((s) => s.city.code === "CAN")!;
    const hotel = (await owner.api.post<{ id: string }>("/hotels", { tripId: TRIP, areaId: "area-can-tianhe", name: "Put Stay Inn", priceCadPerNight: 70 })).body;
    const put = await asOwner.putStay(stop.id, hotel.id, { status: "chosen", rooms: 2 }, "latest");
    expect(put.view.stops.find((s) => s.id === stop.id)!.stays.find((s) => s.hotel.id === hotel.id)).toMatchObject({ status: "chosen", rooms: 2 });
    expect((await refusal(asOwner.putStay(stop.id, hotel.id, { status: "shortlist" }, { version: view.route.version })))?.kind).toBe("conflict");
    await asOwner.removeStay(stop.id, hotel.id, "latest");

    const added = await asOwner.addIdea(TRIP, { cityCode: "CAN", title: "Unplan me" });
    const planned = await asOwner.plan(stop.id, added.activityId, { day: 1 });
    expect(planned.view.stops.find((s) => s.id === stop.id)!.planned.some((a) => a.id === added.activityId)).toBe(true);
    const unplanned = await asOwner.unplan(stop.id, added.activityId);
    expect(unplanned.view.stops.find((s) => s.id === stop.id)!.planned.some((a) => a.id === added.activityId)).toBe(false);
    expect((await asOwner.ideas(TRIP)).some((a) => a.id === added.activityId)).toBe(true);
    await asOwner.removeIdea(added.activityId);
  });

  it("restores a stop with its legs, stays and plans as one live update, leaving out plans whose idea is gone", async () => {
    const before = await route();
    const hotel = (await owner.api.post<{ id: string }>("/hotels", { tripId: TRIP, areaId: "area-can-tianhe", name: "Restore Inn", priceCadPerNight: 70 })).body;
    const kept = await asOwner.addIdea(TRIP, { cityCode: "CAN", title: "Restore plan kept" });
    const heard = listen(TRIP);
    const restored = await asOwner.restoreStop(
      MAIN,
      1,
      {
        cityCode: "CAN",
        nights: 2,
        arriveMode: "hsr",
        notes: "Back again",
        stayCadPerNight: 90,
        arriveCostCad: null,
        legs: [leg("G111")],
        stays: [{ hotelId: hotel.id, status: "chosen", rooms: 1 }],
        plans: [
          { activityId: kept.activityId, day: 2, startTime: "10:00", durationMin: 60 },
          { activityId: "act-never-was", day: 1 },
        ],
      },
      { version: before.route.version },
    );
    heard.stop();
    expect(restored.missingIdeas).toEqual(["act-never-was"]);
    expect(restored.view.stops[1]!.id).toBe(restored.stopId);
    expect(restored.view.stops[1]).toMatchObject({ city: { code: "CAN" }, nights: 2, notes: "Back again", stayCadPerNight: 90 });
    expect(restored.view.stops[1]!.legs.map((l) => l.number)).toEqual(["G111"]);
    expect(restored.view.stops[1]!.stays).toMatchObject([{ hotel: { id: hotel.id }, status: "chosen" }]);
    expect(restored.view.stops[1]!.planned).toMatchObject([{ id: kept.activityId, day: 2, startTime: "10:00" }]);
    expect(heard.changes.filter((c) => c.kind === "route")).toHaveLength(1);

    // A refusal part way (a hotel the trip doesn't have) takes the new stop off again.
    const now = await route();
    const failed = await refusal(
      asOwner.restoreStop(MAIN, 1, { cityCode: "CAN", nights: 1, legs: [leg("G222")], stays: [{ hotelId: "hotel-never-was", status: "shortlist" }], plans: [] }, "latest"),
    );
    expect(failed?.kind).toBe("not_found");
    expect((await route()).stops.map((s) => s.id)).toEqual(now.stops.map((s) => s.id));

    await asOwner.removeStop(restored.stopId, "latest");
    await asOwner.removeIdea(kept.activityId);
  });
});

describe("member actions in-process", () => {
  let limited: Harness;
  beforeAll(async () => {
    limited = await startHarness({ env: { RATE_LIMIT_PER_MINUTE: "5" } });
  });
  afterAll(async () => {
    await limited?.close();
  });

  it("are not rate limited like calls from outside", async () => {
    const me = await signIn(limited.app, "Busy Owner");
    await me.api.post(`/invites/${limited.ownerInvite}/accept`);
    const session = await limited.members.as({ id: me.id, name: "Busy Owner" });
    for (let i = 0; i < 20; i++) await session.read(`/trips/${TRIP}`);
    expect((await session.currentRoute(TRIP))?.route.id).toBe(MAIN);

    // From outside the limit holds, and a guessed in-process header doesn't get around it.
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const res = await limited.app.inject({ method: "GET", url: `/trips/${TRIP}`, headers: { authorization: `Bearer ${me.token}`, "x-gadaboo-in-process": "guess" } });
      statuses.push(res.statusCode);
    }
    expect(statuses).toContain(429);
    expect((await client(limited.app, me.token).get(`/trips/${TRIP}`)).status).toBe(429);
  });
});
