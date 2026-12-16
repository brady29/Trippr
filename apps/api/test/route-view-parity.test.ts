import { applyEdit, deriveRoute, type RouteEdit, type RouteView, type StopLibrary } from "@gadaboo/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signIn, startHarness, type Harness } from "./harness";

/**
 * The browser's Preview of a Route edit (applyEdit) against what the server returns for the same edit: the
 * dates, every Check (Leg labels included), the Budget, the Estimate and the Route's name and tags must match.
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

/** What the Preview has to get right; the version is the server's to bump. */
const worked = (v: RouteView) => ({
  route: { name: v.route.name, tags: v.route.tags, isCurrent: v.route.isCurrent },
  stops: v.stops.map((s) => ({ id: s.id, order: s.order, arrive: s.arrive, depart: s.depart })),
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
      default:
        throw new Error(`The server has no ${edit.kind}`);
    }
  })();
  expect(res.status).toBe(200);
  return res.body;
}

async function expectParity(edit: (view: RouteView) => RouteEdit) {
  const before = await get();
  const e = edit(before);
  const preview = applyEdit(before, e);
  const saved = await send(before, e);
  expect(worked(preview)).toEqual(worked(saved));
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

  it("deletes a stop", async () => {
    await expectParity((v) => ({ kind: "deleteStop", stopId: v.stops.at(-1)!.id }));
  });
});
