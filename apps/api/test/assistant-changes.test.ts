import {
  UNDO_CONFLICT_MESSAGE,
  type AssistantProposalResult,
  type AssistantSettings,
  type AssistantThread,
  type AssistantTurn,
  type ChangeSetList,
  type ChangeSetUndoResult,
  type RouteView,
} from "@gadaboo/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createRepositories } from "../src/repositories";
import type { RoundRequest } from "../src/ai";
import { createScriptedAdapter, type ScriptStep } from "../src/ai/scripted";
import { createFlightPrices } from "../src/services/flights/service";
import { runReminders } from "../src/services/reminders/service";
import { client, signIn, startHarness, type Harness } from "./harness";

const TRIP = "asia-2027";
const MAIN = "route-main";

/** The fake model answers from this queue; each entry sees the request it answers. */
let steps: ((request: RoundRequest) => ScriptStep)[] = [];
/** Runs before the next model turn, once: someone else editing the plan while the agent thinks. */
let beforeTurn: (() => Promise<void>) | null = null;
const model = createScriptedAdapter();
model.script("assistant", async (request) => {
  const hook = beforeTurn;
  beforeTurn = null;
  if (hook) await hook();
  return (steps.shift() ?? (() => ({ text: "Done." })))(request);
});
const requests = () => model.requests("assistant");

type Event = { event: string; data: any };
function parseEvents(text: string): Event[] {
  return text
    .split("\n\n")
    .map((block) => {
      const event = /^event: (.+)$/m.exec(block)?.[1];
      const data = /^data: (.+)$/m.exec(block)?.[1];
      return event && data ? { event, data: JSON.parse(data) } : null;
    })
    .filter((e): e is Event => e !== null);
}

function toolResult(request: RoundRequest): { content: string; is_error?: boolean } {
  const last = request.transcript.at(-1);
  const r = last?.role === "tool" ? last.results[0] : undefined;
  return r?.error !== undefined ? { content: r.error, is_error: true } : { content: String(r?.output) };
}

type Api = ReturnType<typeof client>;

let h: Harness;
let owner: Awaited<ReturnType<typeof signIn>>;
let editor: Awaited<ReturnType<typeof signIn>>;
let viewer: Awaited<ReturnType<typeof signIn>>;

const route = async (api: Api = owner.api) => (await api.get<RouteView>(`/routes/${MAIN}`)).body;
const stopIn = (view: RouteView, code: string) => view.stops.find((s) => s.city.code === code)!;

/** Asks a question; the model calls change_plan once with `changes`, then answers. */
async function change(api: Api, changes: unknown[], message = "Please change the plan", extra: Record<string, unknown> = {}) {
  let raw: { content: string; is_error?: boolean } | undefined;
  steps = [
    () => ({ calls: [{ name: "change_plan", args: { changes, ...extra } }] }),
    (request) => {
      raw = toolResult(request);
      return { text: "Done." };
    },
  ];
  const res = await api.post(`/trips/${TRIP}/assistant`, { message });
  expect(res.status).toBe(200);
  const done = parseEvents(res.text).at(-1)!;
  expect(done.event).toBe("done");
  const result = raw && !raw.is_error ? JSON.parse(raw.content) : { error: raw?.content };
  return { turn: done.data.turn as AssistantTurn, result };
}

const undo = (api: Api, id: string) => api.post<ChangeSetUndoResult>(`/changesets/${id}/undo`);
const history = async (api: Api = owner.api) => (await api.get<ChangeSetList>(`/trips/${TRIP}/changesets?limit=50`)).body.changeSets;

/** The route as a member sees it, without ids that a stop or ticket put back gets anew. */
function shape(view: RouteView) {
  return view.stops.map((s) => ({
    city: s.city.code,
    nights: s.nights,
    arriveMode: s.arriveMode,
    arriveNote: s.arriveNote || null,
    notes: s.notes || null,
    planned: s.planned.map((a) => [a.id, a.day ?? null, a.startTime ?? null, a.durationMin ?? null]).sort(),
    legs: [...s.legs].sort((a, b) => a.seq - b.seq).map((l) => [l.mode, l.from.id, l.to.id, l.number ?? null, l.status, l.departAt ?? null, l.operator ?? null]),
    stays: s.stays.map((st) => [st.hotel.id, st.status]).sort(),
  }));
}

describe("the agent changes the plan", () => {
  beforeAll(async () => {
    h = await startHarness({ modelAdapter: model, env: { ASSISTANT_DAILY_LIMIT: "200" } });
    owner = await signIn(h.app, "Changes Owner");
    editor = await signIn(h.app, "Changes Editor");
    viewer = await signIn(h.app, "Changes Viewer");
    await owner.api.post(`/invites/${h.ownerInvite}/accept`);
    const asEditor = await owner.api.post(`/trips/${TRIP}/invites`, { role: "editor" });
    await editor.api.post(`/invites/${asEditor.body.token}/accept`);
    const asViewer = await owner.api.post(`/trips/${TRIP}/invites`, { role: "viewer" });
    await viewer.api.post(`/invites/${asViewer.body.token}/accept`);
  });

  afterAll(async () => {
    await h?.close();
  });

  beforeEach(() => {
    steps = [];
    beforeTurn = null;
  });

  it("gives editors change_plan, viewers no change tools, and \"Ask me first\" the old cards", async () => {
    const names = () => requests().at(-1)!.tools.map((t) => t.name);
    steps = [() => ({ text: "Hi." })];
    await editor.api.post(`/trips/${TRIP}/assistant`, { message: "Hello?" });
    expect(names()).toContain("change_plan");
    expect(names()).not.toContain("propose_changes");
    expect(requests().at(-1)!.instructions[0]!).toContain("make it with change_plan");
    expect(requests().at(-1)!.instructions[0]!).not.toContain("You never change the plan yourself");
    let thread = (await editor.api.get<AssistantThread>(`/trips/${TRIP}/assistant`)).body;
    expect(thread).toMatchObject({ canPropose: true, askFirst: false, directChanges: true });

    // Viewers: no change tools, and a model that calls one anyway changes nothing.
    const before = await route();
    let raw: { content: string; is_error?: boolean } | undefined;
    steps = [
      () => ({ calls: [{ name: "change_plan", args: { changes: [{ kind: "set_nights", stopId: stopIn(before, "SEL").id, nights: 9 }] } }] }),
      (request) => {
        raw = toolResult(request);
        return { text: "An editor could change that." };
      },
    ];
    await viewer.api.post(`/trips/${TRIP}/assistant`, { message: "Make Seoul 9 nights" });
    expect(names()).not.toContain("change_plan");
    expect(names()).not.toContain("propose_changes");
    expect(raw).toMatchObject({ is_error: true, content: "There is no tool called change_plan." });
    expect((await route()).route.version).toBe(before.route.version);
    expect((await viewer.api.get<AssistantThread>(`/trips/${TRIP}/assistant`)).body).toMatchObject({ canPropose: false, directChanges: false });

    // "Ask me first": every change becomes a card again.
    const set = await editor.api.put<AssistantSettings>(`/trips/${TRIP}/assistant/settings`, { askFirst: true });
    expect(set.body).toEqual({ askFirst: true, directChanges: false });
    steps = [() => ({ text: "Hi." })];
    await editor.api.post(`/trips/${TRIP}/assistant`, { message: "Hello again" });
    expect(names()).toContain("propose_changes");
    expect(names()).not.toContain("change_plan");
    thread = (await editor.api.get<AssistantThread>(`/trips/${TRIP}/assistant`)).body;
    expect(thread).toMatchObject({ askFirst: true, directChanges: false });
    await editor.api.put(`/trips/${TRIP}/assistant/settings`, { askFirst: false });
    expect((await editor.api.put(`/trips/${TRIP}/assistant/settings`, { askFirst: "yes" })).status).toBe(400);
  });

  it("adds 2 nights in Chengdu within one answer, and Undo puts the route back exactly", async () => {
    const before = await route();
    const wuh = stopIn(before, "WUH");
    const { turn, result } = await change(editor.api, [{ kind: "add_stop", cityCode: "CTU", afterStopId: wuh.id, nights: 2 }], "Add 2 nights in Chengdu after Wuhan");

    // The tool told the model it was applied, with the plan as it is now.
    expect(result).toMatchObject({ applied: true, changes: ["Added Chengdu for 2 nights after Wuhan"] });
    expect(result.route.stops.map((s: { city: string }) => s.city)).toContain("Chengdu (CTU)");
    const after = await route();
    expect(after.stops[wuh.order + 1]).toMatchObject({ city: { code: "CTU" }, nights: 2 });
    expect(after.checks.returnDate > before.checks.returnDate).toBe(true);

    // The answer carries a change card with the before and after, and the change set behind it.
    expect(turn.proposals).toBeUndefined();
    const [card] = turn.changes!;
    expect(card).toMatchObject({ status: "applied", via: "agent", routeId: MAIN, changeSetId: result.changeSetId });
    expect(card!.summary).toMatch(/^Added Chengdu for 2 nights after Wuhan\. You're now home on \w+ \d+, 2 days later\.$/);
    expect(card!.diffs[0]!.rows.some((r) => r.before === null && r.after?.startsWith("Chengdu"))).toBe(true);

    // Everyone sees it in History; only editors can undo it.
    const [listed] = await history(viewer.api);
    expect(listed).toMatchObject({ id: card!.changeSetId, actor: { id: editor.id, name: "Changes Editor" }, via: "agent", routeName: "Main", canUndo: false, blocked: null, undoneAt: null });
    expect((await history(editor.api))[0]!.canUndo).toBe(true);

    // The model hears about it on the next question.
    steps = [() => ({ text: "Ok." })];
    await editor.api.post(`/trips/${TRIP}/assistant`, { message: "Thanks" });
    const said = requests()
      .at(-1)!
      .transcript.map((m) => (m.role === "member" ? m.parts.filter((p) => typeof p === "string").join("") : m.role === "model" ? m.text : ""))
      .join("\n");
    expect(said).toContain(`[Changes made: "${card!.summary}" (applied)]`);

    // Anyone who could have made it can undo it: here the owner.
    const res = await undo(owner.api, card!.changeSetId);
    expect(res.status).toBe(200);
    expect(res.body.note).toBe("Undone: Added Chengdu for 2 nights after Wuhan.");
    expect(res.body.changeSet).toMatchObject({ undoneBy: { id: owner.id }, canUndo: false });
    const back = await route();
    expect(back.stops.map((s) => s.id)).toEqual(before.stops.map((s) => s.id));
    expect(shape(back)).toEqual(shape(before));
    expect(back.checks.returnDate).toBe(before.checks.returnDate);

    // The card shows it was undone, and it can't be undone twice.
    const thread = (await editor.api.get<AssistantThread>(`/trips/${TRIP}/assistant`)).body;
    expect(thread.turns.flatMap((t) => t.changes ?? []).find((c) => c.changeSetId === card!.changeSetId)).toMatchObject({ status: "undone" });
    const again = await undo(editor.api, card!.changeSetId);
    expect(again.status).toBe(409);
    expect((again.body as any).error.message).toBe("That change was already undone.");
  });

  it("sends one live route update for a run of several changes, and one for its undo", async () => {
    const before = await route();
    const [a, b] = [stopIn(before, "HKG"), stopIn(before, "CAN")];
    const heard: { kind: string }[] = [];
    const stop = h.live.connect(TRIP, { id: "listener", name: "Listener" }, {
      write(chunk) {
        const event = /^event: (.+)$/m.exec(chunk)?.[1];
        const data = /^data: (.+)$/m.exec(chunk)?.[1];
        if (event === "change" && data) heard.push(JSON.parse(data));
      },
      end() {},
    }, { silent: true });
    const { result } = await change(owner.api, [
      { kind: "add_note", stopId: a.id, note: "One update" },
      { kind: "add_note", stopId: b.id, note: "One update" },
    ]);
    expect(result.applied).toBe(true);
    expect(heard.filter((c) => c.kind === "route")).toHaveLength(1);
    heard.length = 0;
    expect((await owner.api.post<ChangeSetUndoResult>(`/changesets/${result.changeSetId}/undo`)).status).toBe(200);
    stop();
    expect(heard.filter((c) => c.kind === "route")).toHaveLength(1);
    expect((await route()).stops.map((s) => s.notes || null)).toEqual(before.stops.map((s) => s.notes || null));
  });

  it("runs an undo once when two people press Undo at the same moment", async () => {
    const before = await route();
    const seoul = stopIn(before, "SEL");
    const { result } = await change(editor.api, [{ kind: "set_nights", stopId: seoul.id, nights: seoul.nights + 1 }]);
    expect(result.applied).toBe(true);
    const both = await Promise.all([undo(editor.api, result.changeSetId), undo(owner.api, result.changeSetId)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(stopIn(await route(), "SEL").nights).toBe(seoul.nights);
  });

  it("won't undo a change once the route changed after it", async () => {
    const before = await route();
    const seoul = stopIn(before, "SEL");
    const { result } = await change(editor.api, [{ kind: "set_nights", stopId: seoul.id, nights: seoul.nights + 1 }]);
    expect(result.applied).toBe(true);
    const later = await route();
    // Someone else edits the route by hand after it.
    expect((await owner.api.patch(`/stops/${seoul.id}`, { notes: "Later change", version: later.route.version })).status).toBe(200);

    const res = await undo(editor.api, result.changeSetId);
    expect(res.status).toBe(409);
    expect((res.body as any).error).toMatchObject({ code: "version_conflict", message: UNDO_CONFLICT_MESSAGE });
    expect(stopIn(await route(), "SEL").nights).toBe(seoul.nights + 1);
    expect((await history()).find((c) => c.id === result.changeSetId)).toMatchObject({ canUndo: false, blocked: UNDO_CONFLICT_MESSAGE });

    // Put Seoul back by hand for the tests after this one.
    const now = await route();
    await owner.api.patch(`/stops/${seoul.id}`, { nights: seoul.nights, notes: "", version: now.route.version });
  });

  it("lets no viewer or demo visitor write: not by asking, not by undoing", async () => {
    const seoul = stopIn(await route(), "SEL");
    const { result } = await change(editor.api, [{ kind: "add_note", stopId: seoul.id, note: "Palace tickets sell out fast" }]);
    expect(result.applied).toBe(true);
    const version = (await route()).route.version;

    const asViewer = await undo(viewer.api, result.changeSetId);
    expect(asViewer.status).toBe(403);
    const stranger = await signIn(h.app, "Changes Stranger");
    expect((await undo(stranger.api, result.changeSetId)).status).toBe(404);
    expect((await stranger.api.get(`/trips/${TRIP}/changesets`)).status).toBe(404);

    const demoToken = (await client(h.app).post<{ token: string }>("/auth/demo")).body.token;
    const demo = client(h.app, demoToken);
    const demoUndo = await undo(demo, result.changeSetId);
    expect(demoUndo.status).toBe(403);
    expect((demoUndo.body as any).error.message).toBe("The demo account is read-only, so it can't undo changes.");
    expect((await demo.post(`/trips/${TRIP}/assistant`, { message: "Add Chengdu" })).status).toBe(403);
    expect((await demo.put(`/trips/${TRIP}/assistant/settings`, { askFirst: true })).status).toBe(403);
    // The demo only opens its own trip: there the agent is off for it, and History offers no undo.
    expect((await demo.get<AssistantThread>(`/trips/demo-trip/assistant`)).body).toMatchObject({ reason: "demo", directChanges: false });
    const demoHistory = await demo.get<ChangeSetList>(`/trips/demo-trip/changesets?limit=50`);
    expect(demoHistory.status).toBe(200);
    expect(demoHistory.body.changeSets.every((c) => !c.canUndo)).toBe(true);
    expect((await route()).route.version).toBe(version);

    expect((await undo(editor.api, result.changeSetId)).status).toBe(200);
    expect(stopIn(await route(), "SEL").notes || null).toBe(null);
  });

  it("makes every new kind of change, and undoing them puts everything back", async () => {
    // A hotel in Guangzhou and two travel ideas to Changsha to work with.
    let view = await route();
    const changsha = stopIn(view, "CSX");
    const guangzhou = stopIn(view, "CAN");
    const hotel = (await owner.api.post<{ id: string }>("/hotels", { tripId: TRIP, areaId: "area-can-tianhe", name: "Tianhe Inn", priceCadPerNight: 80 })).body;
    const shortlisted = (await owner.api.post<{ id: string }>("/hotels", { tripId: TRIP, areaId: "area-can-tianhe", name: "Lake View", priceCadPerNight: 120 })).body;
    view = (await owner.api.put<RouteView>(`/stops/${guangzhou.id}/stays/${shortlisted.id}`, { status: "chosen", version: view.route.version })).body;
    for (const number of ["G87", "G651"]) {
      view = (
        await owner.api.post<RouteView>(`/stops/${changsha.id}/legs`, {
          mode: "hsr",
          from: { kind: "station", id: "stn-guangzhou-south" },
          to: { kind: "station", id: "stn-changsha-south" },
          number,
          departAt: `${stopIn(view, "CSX").arrive}T08:00+08:00`,
          status: "idea",
          version: view.route.version,
        })
      ).body;
    }
    const before = await route();
    const g87 = stopIn(before, "CSX").legs.find((l) => l.number === "G87");
    const g651 = stopIn(before, "CSX").legs.find((l) => l.number === "G651");
    const ids = before.stops.map((s) => s.id);
    const [bjs, csx, wuh] = [stopIn(before, "BJS"), stopIn(before, "CSX"), stopIn(before, "WUH")];
    const swapped = [...ids];
    [swapped[3], swapped[4]] = [swapped[4]!, swapped[3]!];

    const first = await change(editor.api, [
      { kind: "reorder_stops", stopIds: swapped },
      { kind: "move_nights", fromStopId: bjs.id, toStopId: csx.id, nights: 1 },
      { kind: "set_arrive_mode", stopId: csx.id, arriveMode: "train", arriveNote: "Slow train" },
      { kind: "add_note", stopId: wuh.id, note: "Hot dry noodles on the first morning" },
      { kind: "schedule_activity", stopId: stopIn(before, "SEL").id, activityId: "act-sel-gwangjang", day: 3, startTime: "18:00" },
    ]);
    expect(first.result).toMatchObject({ applied: true });
    expect(first.result.changes).toEqual([
      `Moved ${before.stops[3]!.city.name} before ${before.stops[5]!.city.name}`,
      "Moved 1 night from Beijing to Changsha",
      "Changed how you get to Changsha: high-speed train → train",
      'Added a note to Wuhan: "Hot dry noodles on the first morning"',
      expect.stringMatching(/^(Planned|Moved) Gwangjang Market on Day 3 \(.+\) at 18:00$/),
    ]);
    expect(stopIn(await route(), "CSX")).toMatchObject({ arriveMode: "train", arriveNote: "Slow train" });
    const second = await change(editor.api, [
      { kind: "unplan_activity", stopId: stopIn(before, "SEL").id, activityId: "act-sel-bukhansan" },
      { kind: "patch_leg", legId: g87!.id, number: "G89", departAt: `${csx.arrive}T07:00+08:00` },
      { kind: "remove_leg", legId: g651!.id },
      { kind: "choose_stay", stopId: guangzhou.id, hotelId: hotel.id },
    ]);
    expect(second.result).toMatchObject({ applied: true });

    view = await route();
    expect(view.stops.map((s) => s.id)).toEqual(swapped);
    expect(stopIn(view, "BJS").nights).toBe(bjs.nights - 1);
    // Changing Changsha's tickets sets how you get there from the last one, as a hand edit does.
    expect(stopIn(view, "CSX")).toMatchObject({ nights: csx.nights + 1, arriveMode: "hsr", arriveNote: "Slow train" });
    expect(stopIn(view, "WUH").notes).toBe("Hot dry noodles on the first morning");
    expect(stopIn(view, "SEL").planned.find((a) => a.id === "act-sel-gwangjang")).toMatchObject({ day: 3, startTime: "18:00" });
    expect(stopIn(view, "SEL").planned.some((a) => a.id === "act-sel-bukhansan")).toBe(false);
    const numbers = stopIn(view, "CSX").legs.map((l) => l.number);
    expect(numbers).toContain("G89");
    expect(numbers).not.toContain("G87");
    expect(numbers).not.toContain("G651");
    expect(stopIn(view, "CAN").stays.map((st) => [st.hotel.name, st.status]).sort()).toEqual([
      ["Lake View", "shortlist"],
      ["Tianhe Inn", "chosen"],
    ]);

    // Newest first, each back to exactly how it was.
    // The earlier one waits for the later one.
    expect((await history()).find((c) => c.id === first.result.changeSetId)).toMatchObject({ canUndo: false, blocked: UNDO_CONFLICT_MESSAGE });
    expect((await undo(owner.api, first.result.changeSetId)).status).toBe(409);
    expect((await undo(editor.api, second.result.changeSetId)).status).toBe(200);
    expect((await history()).find((c) => c.id === first.result.changeSetId)).toMatchObject({ canUndo: true, blocked: null });
    expect((await undo(owner.api, first.result.changeSetId)).status).toBe(200);
    const back = await route();
    expect(back.stops.map((s) => s.id)).toEqual(ids);
    expect(shape(back)).toEqual(shape(before));
  });

  it("asks before removing a stop, and Undo brings it back with its plans and tickets", async () => {
    const before = await route();
    const changsha = stopIn(before, "CSX");
    const { turn, result } = await change(editor.api, [{ kind: "remove_stop", stopId: changsha.id }], "Drop Changsha");
    expect(result).toMatchObject({ applied: false, asked: "It removes a stop." });
    expect(result.note).toMatch(/^Nothing has changed\./);
    expect(turn.changes).toBeUndefined();
    const [card] = turn.proposals!;
    expect(card).toMatchObject({ kind: "remove_stop", status: "open", ask: "It removes a stop.", summary: `Remove Changsha (${changsha.nights} nights) from the route` });
    expect(card!.diff!.rows.find((r) => r.before?.startsWith("Changsha"))!.after).toBeNull();
    expect((await route()).route.version).toBe(before.route.version);

    // The member approves it; it is recorded like any other change, so it can be undone.
    const applied = await editor.api.post<AssistantProposalResult>(`/trips/${TRIP}/assistant/proposals/${card!.id}/apply`);
    expect(applied.body.proposal).toMatchObject({ status: "applied" });
    expect(applied.body.proposal.changeSetId).toBeTruthy();
    expect((await route()).stops.some((s) => s.city.code === "CSX")).toBe(false);

    const res = await undo(editor.api, applied.body.proposal.changeSetId!);
    expect(res.status).toBe(200);
    const back = await route();
    expect(back.stops.map((s) => s.city.code)).toEqual(before.stops.map((s) => s.city.code));
    expect(shape(back)).toEqual(shape(before));
  });

  it("asks first for big changes: many nights, another route, more than 5 at once", async () => {
    const before = await route();
    const [bjs, wuh] = [stopIn(before, "BJS"), stopIn(before, "WUH")];

    const nights = await change(editor.api, [
      { kind: "set_nights", stopId: bjs.id, nights: bjs.nights - 2 },
      { kind: "set_nights", stopId: wuh.id, nights: wuh.nights - 2 },
    ]);
    expect(nights.result).toMatchObject({ applied: false, asked: "It removes 4 nights." });
    expect(nights.turn.proposals).toHaveLength(2);

    const other = (await owner.api.get<{ routes: { id: string; name: string; isCurrent: boolean }[] }>(`/trips/${TRIP}`)).body.routes.find((r) => !r.isCurrent)!;
    const otherView = (await owner.api.get<RouteView>(`/routes/${other.id}`)).body;
    const target = otherView.stops[0]!;
    const unnamed = await change(editor.api, [{ kind: "add_note", stopId: target.id, note: "Check this" }], "Add a note", { routeId: other.id });
    expect(unnamed.result).toMatchObject({ applied: false, asked: `It changes the route "${other.name}", not the current one.` });
    const named = await change(editor.api, [{ kind: "add_note", stopId: target.id, note: "Check this" }], `Add a note on the ${other.name} route`, { routeId: other.id });
    expect(named.result).toMatchObject({ applied: true });
    expect((await undo(editor.api, named.result.changeSetId)).status).toBe(200);

    const six = before.stops.slice(0, 6).map((s) => ({ kind: "add_note", stopId: s.id, note: "Note" }));
    const many = await change(editor.api, six);
    expect(many.result).toMatchObject({ applied: false, asked: "That's 6 changes at once." });
    expect(many.result.suggested).toHaveLength(5);
    expect(many.result.dropped).toHaveLength(1);
    expect((await route()).route.version).toBe(before.route.version);
  });

  it("protects booked tickets: never changed or removed by the agent, and moving one asks first", async () => {
    let view = await route();
    const hongKong = stopIn(view, "HKG");
    view = (
      await owner.api.post<RouteView>(`/stops/${hongKong.id}/legs`, {
        mode: "hsr",
        from: { kind: "station", id: "stn-shenzhen-north" },
        to: { kind: "station", id: "stn-west-kowloon" },
        number: "G6501",
        departAt: `${hongKong.arrive}T09:00+08:00`,
        arriveAt: `${hongKong.arrive}T09:20+08:00`,
        status: "booked",
        version: view.route.version,
      })
    ).body;
    const booked = stopIn(view, "HKG").legs.find((l) => l.number === "G6501")!;
    const before = await route();

    const removeLeg = await change(editor.api, [{ kind: "remove_leg", legId: booked.id }]);
    expect(removeLeg.result).toMatchObject({ applied: false });
    expect(removeLeg.result.dropped[0].reason).toMatch(/is booked/);
    const patchLeg = await change(editor.api, [{ kind: "patch_leg", legId: booked.id, number: "G6503" }]);
    expect(patchLeg.result.dropped[0].reason).toMatch(/is booked/);

    // Moving it is only made after the member approves.
    const taipei = stopIn(before, "TPE");
    const moving = await change(editor.api, [{ kind: "set_nights", stopId: taipei.id, nights: taipei.nights + 1, moveBookings: true }]);
    expect(moving.result).toMatchObject({ applied: false });
    expect(moving.result.asked).toMatch(/off its booked dates/);
    const removing = await change(editor.api, [{ kind: "remove_stop", stopId: hongKong.id }]);
    expect(removing.result).toMatchObject({ applied: false, asked: "It removes a stop." });
    expect((await route()).route.version).toBe(before.route.version);

    const legNow = await route();
    await owner.api.del(`/legs/${booked.id}?version=${legNow.route.version}`);
  });

  it("checks again when the plan changed while the agent was thinking", async () => {
    const before = await route();
    const seoul = stopIn(before, "SEL");
    // Someone edits the route after the question started.
    beforeTurn = async () => {
      const v = await route();
      await owner.api.patch(`/stops/${seoul.id}`, { notes: "Edited meanwhile", version: v.route.version });
    };
    const ok = await change(editor.api, [{ kind: "set_nights", stopId: seoul.id, nights: seoul.nights + 1 }]);
    expect(ok.result).toMatchObject({ applied: true });
    expect(ok.result.planChanged).toMatch(/^Someone changed the plan while you were working on this\./);
    expect(stopIn(await route(), "SEL")).toMatchObject({ nights: seoul.nights + 1, notes: "Edited meanwhile" });
    expect((await undo(editor.api, ok.result.changeSetId)).status).toBe(200);

    // A stop the change needs is gone by the time it is made: nothing changes, and the model is told why.
    let v = await route();
    v = (await owner.api.post<RouteView>(`/routes/${MAIN}/stops`, { cityCode: "OSA", nights: 2, version: v.route.version })).body;
    const osaka = stopIn(v, "OSA");
    beforeTurn = async () => {
      const now = await route();
      await owner.api.del(`/stops/${osaka.id}?version=${now.route.version}`);
    };
    const gone = await change(editor.api, [{ kind: "set_nights", stopId: osaka.id, nights: 3 }]);
    expect(gone.result).toMatchObject({ applied: false });
    expect(gone.result.dropped[0].reason).toMatch(/There is no stop/);
    expect(gone.turn.changes).toBeUndefined();
    await owner.api.patch(`/stops/${seoul.id}`, { notes: "", version: (await route()).route.version });
  });

  it("forgets change sets older than 30 days in the reminders job", async () => {
    const repos = createRepositories(h.db);
    const made = (id: string, createdAt: string) => ({
      id,
      tripId: TRIP,
      routeId: MAIN,
      actorId: editor.id,
      via: "agent" as const,
      summary: "A change.",
      lines: ["A change"],
      ops: [],
      inverse: [],
      versionBefore: 1,
      versionAfter: 2,
      createdAt,
    });
    await repos.changeSets.create(made("cs_recent", "2026-02-15T10:00:00.000Z"));
    await repos.changeSets.create({
      id: "cs_old",
      tripId: TRIP,
      routeId: MAIN,
      actorId: editor.id,
      via: "agent",
      summary: "Old change.",
      lines: ["Old change"],
      ops: [],
      inverse: [],
      versionBefore: 1,
      versionAfter: 2,
      createdAt: "2026-01-02T10:00:00.000Z",
    });
    expect((await history()).some((c) => c.id === "cs_old")).toBe(true);
    const log = { info: () => {}, warn: () => {} };
    await runReminders(
      { repos, flights: createFlightPrices({ config: h.config, repos }), telegram: null, mailer: null, publicWebUrl: "https://gadaboo.example" },
      { today: "2026-03-01", log },
    );
    expect(await repos.changeSets.get("cs_old")).toBeNull();
    expect((await history()).some((c) => c.id === "cs_old")).toBe(false);
    // Recent ones stay.
    expect(await repos.changeSets.get("cs_recent")).toMatchObject({ id: "cs_recent", summary: "A change." });
  });
});
