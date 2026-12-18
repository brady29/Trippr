import type { AssistantProposal, AssistantProposalResult, AssistantThread, AssistantTurn, LibraryActivity, RouteView } from "@gadaboo/contracts";
import { shortDate } from "@gadaboo/rules";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { RoundRequest } from "../src/ai";
import { createScriptedAdapter, type ScriptStep } from "../src/ai/scripted";
import type { LookupResult } from "../src/services/inbox/lookup";
import type { GeoResult, Geocoder } from "../src/services/places/geocoder";
import { client, signIn, startHarness, type Harness } from "./harness";
import { lookupResponder, memberText } from "./model-kit";

const TRIP = "asia-2027";
const MAIN = "route-main";

/** The scripted model answers the assistant's rounds from this queue; each entry sees the request it answers. */
let steps: ((request: RoundRequest) => ScriptStep)[] = [];
const model = createScriptedAdapter();
model.script("assistant", (request) => (steps.shift() ?? (() => ({ text: "Done." })))(request));
const lastRequest = () => model.requests("assistant").at(-1)!;

/** The same model stands in for the Feature 4 place lookup (Search and Maps grounding): it answers by title. */
const answers = new Map<string, LookupResult>();
model.script("lookup", lookupResponder(answers));

/** Stands in for OpenStreetMap. */
const points = new Map<string, GeoResult>();
const fakeGeocoder: Geocoder = { name: "fake-proposals", search: async (query) => points.get(query.text) ?? null };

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

function toolResults(request: RoundRequest): { content: string; is_error?: boolean }[] {
  const last = request.transcript.at(-1);
  if (!last || last.role !== "tool") return [];
  return last.results.map((r) => (r.error !== undefined ? { content: r.error, is_error: true } : { content: String(r.output) }));
}

/** Everything said so far in a request: the history, then the question. */
const memberAndModelText = (request: RoundRequest) =>
  request.transcript.map((t) => (t.role === "member" ? t.parts.filter((p) => typeof p === "string").join("") : t.role === "model" ? t.text : "")).join("\n");

type Api = ReturnType<typeof client>;

let h: Harness;
let owner: Awaited<ReturnType<typeof signIn>>;
let editor: Awaited<ReturnType<typeof signIn>>;
let viewer: Awaited<ReturnType<typeof signIn>>;

const route = async (api: Api = owner.api) => (await api.get<RouteView>(`/routes/${MAIN}`)).body;
const stopIn = (view: RouteView, code: string) => view.stops.find((s) => s.city.code === code)!;

/**
 * Asks a question; the model calls propose_changes once with `proposals`,
 * then answers. Returns the finished turn and what the tool told the model.
 */
async function propose(api: Api, proposals: unknown[], message = "Can you change the plan?") {
  let result: { content: string; is_error?: boolean } | undefined;
  steps = [
    () => ({ call: { name: "propose_changes", args: { proposals } } }),
    (request) => {
      result = toolResults(request)[0];
      return { text: "Here's what I'd suggest." };
    },
  ];
  const res = await api.post(`/trips/${TRIP}/assistant`, { message });
  expect(res.status).toBe(200);
  const events = parseEvents(res.text);
  const done = events.at(-1)!;
  expect(done.event).toBe("done");
  return { turn: done.data.turn as AssistantTurn, result: result!, events };
}

const apply = (api: Api, id: string) => api.post<AssistantProposalResult>(`/trips/${TRIP}/assistant/proposals/${id}/apply`);
const dismiss = (api: Api, id: string) => api.post<AssistantProposalResult>(`/trips/${TRIP}/assistant/proposals/${id}/dismiss`);

describe("assistant suggested changes", () => {
  beforeAll(async () => {
    h = await startHarness({
      modelAdapter: model,
      geocoder: fakeGeocoder,
      // Suggestions with Apply and Dismiss: what every editor gets with direct changes off (see assistant-changes.test.ts).
      env: { INBOX_LOOKUP: "on", ASSISTANT_DAILY_LIMIT: "100", AGENT_DIRECT_CHANGES: "off" },
    });
    owner = await signIn(h.app, "Proposals Owner");
    editor = await signIn(h.app, "Proposals Editor");
    viewer = await signIn(h.app, "Proposals Viewer");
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
  });

  it("offers propose_changes to editors and owners, never to viewers", async () => {
    const names = () => lastRequest().tools.map((t) => t.name);
    steps = [() => ({ text: "Hi." })];
    await editor.api.post(`/trips/${TRIP}/assistant`, { message: "Hello?" });
    expect(names()).toContain("propose_changes");
    expect(names().at(-1)).toBe("propose_changes");
    expect(lastRequest().ground).toEqual(["web"]);
    expect(lastRequest().instructions[0]!).toContain("propose_changes");
    // The model is shown every kind of suggestion it may make.
    expect(JSON.stringify(lastRequest().tools.at(-1)!.jsonSchema)).toContain("add_leg");

    steps = [() => ({ text: "Hi." })];
    await viewer.api.post(`/trips/${TRIP}/assistant`, { message: "Hello?" });
    expect(names()).not.toContain("propose_changes");

    // A viewer's model that calls it anyway gets an error and no cards.
    let result: { content: string; is_error?: boolean } | undefined;
    steps = [
      () => ({ call: { name: "propose_changes", args: { proposals: [{ kind: "set_nights", stopId: "x", nights: 9 }] } } }),
      (request) => {
        result = toolResults(request)[0];
        return { text: "I can't change that." };
      },
    ];
    const res = await viewer.api.post(`/trips/${TRIP}/assistant`, { message: "Make Seoul 9 nights" });
    expect(result).toMatchObject({ is_error: true, content: "There is no tool called propose_changes." });
    expect(parseEvents(res.text).at(-1)!.data.turn.proposals).toBeUndefined();

    expect((await viewer.api.get<AssistantThread>(`/trips/${TRIP}/assistant`)).body.canPropose).toBe(false);
    expect((await editor.api.get<AssistantThread>(`/trips/${TRIP}/assistant`)).body.canPropose).toBe(true);
  });

  it("stores open suggestions on the answer, against the route version, and writes nothing", async () => {
    const before = await route();
    const seoul = stopIn(before, "SEL");
    const { turn, result, events } = await propose(editor.api, [{ kind: "set_nights", stopId: seoul.id, nights: seoul.nights + 1 }]);
    expect(events.some((e) => e.event === "tool" && e.data.label === "Preparing suggested changes…")).toBe(true);
    expect(turn.proposals).toHaveLength(1);
    const [p] = turn.proposals!;
    expect(p).toMatchObject({
      kind: "set_nights",
      routeId: MAIN,
      version: before.route.version,
      status: "open",
      summary: `Seoul: ${seoul.nights} → ${seoul.nights + 1} nights`,
      change: { kind: "set_nights", stopId: seoul.id, nights: seoul.nights + 1 },
    });
    expect(JSON.parse(result.content)).toMatchObject({ suggested: [{ id: p!.id, summary: p!.summary }] });
    // The card shows the stops before and after: Seoul gains a night, and the day home moves.
    const seoulRow = p!.diff!.rows.find((r) => r.before?.startsWith("Seoul"))!;
    expect(seoulRow.before).toContain(`${seoul.nights} nights`);
    expect(seoulRow.after).toContain(`${seoul.nights + 1} nights`);
    const home = p!.diff!.rows.at(-1)!;
    expect(home.before).toMatch(/^Home · /);
    expect(home.after).not.toBe(home.before);
    // Nothing changed yet.
    expect((await route()).route.version).toBe(before.route.version);
    expect(stopIn(await route(), "SEL").nights).toBe(seoul.nights);

    // It survives a reload, and the model hears about it on the next question.
    const thread = (await editor.api.get<AssistantThread>(`/trips/${TRIP}/assistant`)).body;
    expect(thread.turns.at(-1)!.proposals![0]!.id).toBe(p!.id);
    steps = [() => ({ text: "Ok." })];
    await editor.api.post(`/trips/${TRIP}/assistant`, { message: "Thanks" });
    const history = memberAndModelText(lastRequest());
    expect(history).toContain(`[Suggested changes: "${p!.summary}" (open)]`);

    // Applying it goes through PATCH /stops/:id as the editor.
    const res = await apply(editor.api, p!.id);
    expect(res.status).toBe(200);
    expect(res.body.proposal).toMatchObject({ id: p!.id, status: "applied", target: { kind: "route", routeId: MAIN } });
    const after = await route();
    expect(stopIn(after, "SEL").nights).toBe(seoul.nights + 1);
    expect(after.route.version).toBeGreaterThan(before.route.version);
    // Applying twice changes nothing more.
    expect((await apply(editor.api, p!.id)).body.proposal.status).toBe("applied");
    expect(stopIn(await route(), "SEL").nights).toBe(seoul.nights + 1);
  });

  it("applies each kind through the normal API, and applying one keeps its siblings open", async () => {
    const before = await route();
    const seoul = stopIn(before, "SEL");
    const wuhan = stopIn(before, "WUH");
    const stops = before.stops.length;
    const { turn } = await propose(owner.api, [
      { kind: "plan_activity", stopId: seoul.id, activityId: "act-sel-gwangjang", day: 2, startTime: "10:00", durationMin: 120 },
      { kind: "add_stop", cityCode: "TAE", afterStopId: seoul.id, nights: 2 },
      { kind: "add_leg", stopId: wuhan.id, mode: "hsr", from: { hubId: "stn-changsha-south" }, to: { cityCode: "WUH" }, number: "G99", departAt: `${wuhan.arrive}T09:00+08:00` },
      { kind: "set_nights", stopId: wuhan.id, nights: wuhan.nights + 1 },
    ]);
    expect(turn.proposals!.map((p) => p.kind)).toEqual(["plan_activity", "add_stop", "add_leg", "set_nights"]);
    const [plan, addStop, addLeg, nights] = turn.proposals!;
    expect(plan!.summary).toMatch(/^Plan Gwangjang Market on Day \d+ \(.+\) at 10:00 for 120 min$/);
    expect(addStop!.summary).toBe("Add Daegu for 2 nights after Seoul");
    expect(addLeg!.summary).toMatch(/^Add a high-speed train idea to Wuhan: Changsha South → Wuhan \(G99, /);
    expect(addLeg!.change).toMatchObject({ from: { kind: "station", id: "stn-changsha-south" }, to: { kind: "station", id: "stn-wuhan" } });

    const planned = await apply(owner.api, plan!.id);
    expect(planned.body.proposal).toMatchObject({ status: "applied", target: { kind: "itinerary", routeId: MAIN } });
    expect(stopIn(await route(), "SEL").planned.find((a) => a.id === "act-sel-gwangjang")).toMatchObject({ day: 2, startTime: "10:00", durationMin: 120 });

    expect((await apply(owner.api, addStop!.id)).body.proposal.status).toBe("applied");
    let view = await route();
    expect(view.stops).toHaveLength(stops + 1);
    expect(view.stops[seoul.order + 1]!.city.code).toBe("TAE");
    expect(view.stops[seoul.order + 1]!.nights).toBe(2);
    // The Wuhan card's before/after now starts from the route with Daegu in it.
    expect(nights!.diff!.rows.some((r) => r.before?.startsWith("Daegu"))).toBe(false);
    const afterStop = (await owner.api.get<AssistantThread>(`/trips/${TRIP}/assistant`)).body.turns.at(-1)!.proposals!.find((p) => p.id === nights!.id)!;
    const wuhanNow = stopIn(view, "WUH");
    const wuhanRow = afterStop.diff!.rows.find((r) => r.before?.startsWith("Wuhan"))!;
    expect(wuhanRow.before).toContain(`${wuhanNow.nights} nights`);
    expect(wuhanRow.before).toContain(shortDate(wuhanNow.arrive));
    expect(afterStop.diff).not.toEqual(nights!.diff);

    // The route moved on, but only by this member's own applied suggestion: the rest still apply.
    const leg = await apply(owner.api, addLeg!.id);
    expect(leg.status).toBe(200);
    view = await route();
    expect(stopIn(view, "WUH").legs.find((l) => l.number === "G99")).toMatchObject({ status: "idea", mode: "hsr" });

    expect((await apply(owner.api, nights!.id)).status).toBe(200);
    expect(stopIn(await route(), "WUH").nights).toBe(wuhan.nights + 1);

    const thread = (await owner.api.get<AssistantThread>(`/trips/${TRIP}/assistant`)).body;
    expect(thread.turns.at(-1)!.proposals!.map((p) => p.status)).toEqual(["applied", "applied", "applied", "applied"]);
  });

  it("goes stale when the route changes before Apply, with a friendly 409", async () => {
    const view = await route();
    const beijing = stopIn(view, "BJS");
    const { turn } = await propose(editor.api, [{ kind: "set_nights", stopId: beijing.id, nights: beijing.nights + 2 }]);
    const p = turn.proposals![0]!;

    // Someone else edits the route by hand.
    expect((await owner.api.patch(`/stops/${beijing.id}`, { notes: "Moved things around", version: view.route.version })).status).toBe(200);

    const res = await apply(editor.api, p.id);
    expect(res.status).toBe(409);
    expect((res.body as any).error).toMatchObject({ code: "version_conflict", message: "The plan changed; ask again." });
    expect(stopIn(await route(), "BJS").nights).toBe(beijing.nights);
    const stored = (await editor.api.get<AssistantThread>(`/trips/${TRIP}/assistant`)).body.turns.at(-1)!.proposals![0]!;
    expect(stored).toMatchObject({ id: p.id, status: "stale", note: "The plan changed; ask again." });
  });

  it("shows a suggestion as stale on reload once its route has changed", async () => {
    const view = await route();
    const hongKong = stopIn(view, "HKG");
    const { turn } = await propose(editor.api, [{ kind: "set_nights", stopId: hongKong.id, nights: hongKong.nights + 1 }]);
    expect((await owner.api.patch(`/stops/${hongKong.id}`, { notes: "Changed", version: view.route.version })).status).toBe(200);
    const thread = (await editor.api.get<AssistantThread>(`/trips/${TRIP}/assistant`)).body;
    const stored = thread.turns.flatMap((t) => t.proposals ?? []).find((p) => p.id === turn.proposals![0]!.id)!;
    expect(stored.status).toBe("stale");
  });

  it("dismisses a suggestion, which then can't be applied", async () => {
    const view = await route();
    const canton = stopIn(view, "CAN");
    const { turn } = await propose(editor.api, [{ kind: "set_nights", stopId: canton.id, nights: canton.nights + 1 }]);
    const p = turn.proposals![0]!;
    const res = await dismiss(editor.api, p.id);
    expect(res.status).toBe(200);
    expect(res.body.proposal).toMatchObject({ id: p.id, status: "dismissed" });
    expect((await apply(editor.api, p.id)).status).toBe(400);
    expect(stopIn(await route(), "CAN").nights).toBe(canton.nights);
    expect((await dismiss(editor.api, "prop_unknown")).status).toBe(404);
  });

  it("prepares suggestions after the round's lookups, and checks the input itself", async () => {
    const seoul = stopIn(await route(), "SEL");
    let results: { content: string; is_error?: boolean }[] = [];
    steps = [
      () => ({
        calls: [
          { name: "propose_changes", args: { proposals: [{ kind: "set_nights", stopId: seoul.id, nights: seoul.nights + 3 }] } },
          { name: "get_route" },
          { name: "propose_changes", args: { proposals: [] } },
        ],
      }),
      (request) => {
        results = toolResults(request);
        return { text: "Done." };
      },
    ];
    const res = await editor.api.post(`/trips/${TRIP}/assistant`, { message: "More Seoul?" });
    const events = parseEvents(res.text);
    // The lookup runs first; the suggestions one at a time after it.
    expect(events.filter((e) => e.event === "tool").map((e) => e.data.name)).toEqual(["get_route", "propose_changes", "propose_changes"]);
    // Each result still answers its own call, in call order.
    expect(results.map((r) => Boolean(r.is_error))).toEqual([false, false, true]);
    expect(results[2]!.content).toMatch(/^Invalid input for propose_changes: proposals/);
    expect(events.at(-1)!.data.turn.proposals).toHaveLength(1);
  });

  it("drops suggestions with unknown or mismatched ids, telling the model why", async () => {
    const view = await route();
    const seoul = stopIn(view, "SEL");
    const changsha = stopIn(view, "CSX");
    const { turn, result } = await propose(editor.api, [
      { kind: "set_nights", stopId: "stop-made-up", nights: 3 },
      { kind: "plan_activity", stopId: changsha.id, activityId: "act-teamlab" },
      { kind: "plan_activity", stopId: seoul.id, activityId: "act-made-up" },
      { kind: "add_stop", cityCode: "ZZZ", nights: 2 },
      { kind: "set_nights", stopId: changsha.id, nights: changsha.nights + 1 },
    ]);
    expect(turn.proposals!.map((p) => p.change)).toEqual([{ kind: "set_nights", stopId: changsha.id, nights: changsha.nights + 1 }]);
    const body = JSON.parse(result.content) as { dropped: { n: number; reason: string }[] };
    expect(body.dropped.map((d) => d.n)).toEqual([1, 2, 3, 4]);
    expect(body.dropped[0]!.reason).toMatch(/no stop stop-made-up/);
    expect(body.dropped[1]!.reason).toMatch(/is in Tokyo, but stop .* is Changsha/);
    expect(body.dropped[2]!.reason).toMatch(/no activity act-made-up/);
    expect(body.dropped[3]!.reason).toMatch(/no city ZZZ/);
  });

  // The pin rules themselves are member actions (members.test.ts); this is the assistant's one check that they apply.
  it("finds the place behind a new idea: links, and a pin when the lookup is confident", async () => {
    answers.set("Shibuya Sky", {
      placeName: "SHIBUYA SKY",
      address: "2-24-12 Shibuya, Shibuya City, Tokyo",
      cityCode: "TYO",
      website: "https://www.shibuya-scramble-square.com/sky/",
      ticketUrl: "https://www.shibuya-scramble-square.com/sky/ticket/",
      reserveUrl: null,
      eventDate: null,
      confidence: "high",
      evidence: ["Official site."],
      seenUrls: ["https://www.shibuya-scramble-square.com/sky/", "https://www.shibuya-scramble-square.com/sky/ticket/"],
    });
    points.set("SHIBUYA SKY, 2-24-12 Shibuya, Shibuya City, Tokyo", {
      lat: 35.6585,
      lon: 139.7023,
      address: "SHIBUYA SKY, Shibuya Scramble Square, Shibuya, Tokyo, Japan",
      osmId: "way/77",
    });
    const { turn } = await propose(editor.api, [{ kind: "add_activity", cityCode: "TYO", title: "Shibuya Sky", tags: ["view"], note: "Best at sunset." }], "Add Shibuya Sky as an idea");
    const asked = memberText(model.requests("lookup").at(-1)!);
    expect(asked).toContain('What to find: the place "Shibuya Sky"');
    expect(asked).toContain("(code TYO)");
    const p = turn.proposals![0]!;
    expect(p).toMatchObject({
      kind: "add_activity",
      routeId: null,
      version: null,
      summary: `Add "Shibuya Sky" to Tokyo's ideas`,
      detail: "Found website, tickets; pin on the map.",
      change: { place: { placeStatus: "placed", website: "https://www.shibuya-scramble-square.com/sky/" } },
    });
    // Still only a suggestion.
    expect((await owner.api.get<LibraryActivity[]>(`/trips/${TRIP}/activities`)).body.some((a) => a.title === "Shibuya Sky")).toBe(false);

    const res = await apply(editor.api, p.id);
    expect(res.status).toBe(200);
    const added = (await owner.api.get<LibraryActivity[]>(`/trips/${TRIP}/activities`)).body.find((a) => a.title === "Shibuya Sky")!;
    expect(added).toMatchObject({
      cityCode: "TYO",
      tags: ["view"],
      website: "https://www.shibuya-scramble-square.com/sky/",
      ticketUrl: "https://www.shibuya-scramble-square.com/sky/ticket/",
      lat: 35.6585,
      lon: 139.7023,
      placeStatus: "placed",
    });
    expect(res.body.proposal).toMatchObject({ status: "applied", target: { kind: "map", focus: [`act:${added.id}`] } });
    const comments = (await owner.api.get<{ text: string }[]>(`/activities/${added.id}/comments`)).body;
    expect(comments.map((c) => c.text)).toContain("Best at sunset.");

    // Now it exists, suggesting it again is dropped as a duplicate.
    const again = await propose(editor.api, [{ kind: "add_activity", cityCode: "TYO", title: "shibuya sky" }]);
    expect(again.turn.proposals).toBeUndefined();
    expect(again.result.content).toMatch(/already an idea in Tokyo/);
  });

  it("fills in an idea someone added meanwhile instead of failing", async () => {
    const { turn } = await propose(editor.api, [{ kind: "add_activity", cityCode: "TYO", title: "Golden Gai", url: "https://www.goldengai.jp/" }]);
    const p = turn.proposals![0]!;
    const mine = (await owner.api.post<LibraryActivity>("/activities", { tripId: TRIP, cityCode: "TYO", title: "golden-gai" })).body;
    const res = await apply(editor.api, p.id);
    expect(res.body.proposal).toMatchObject({ status: "applied", note: `"golden-gai" is already one of Tokyo's ideas; filled in missing links.`, target: { focus: [`act:${mine.id}`] } });
    const all = (await owner.api.get<LibraryActivity[]>(`/trips/${TRIP}/activities`)).body.filter((a) => a.cityCode === "TYO" && /golden.gai/i.test(a.title));
    expect(all).toMatchObject([{ id: mine.id, url: "https://www.goldengai.jp/" }]);
  });

  it("treats a title that differs only in punctuation as the Same idea when the change runs", async () => {
    const { turn } = await propose(editor.api, [{ kind: "add_activity", cityCode: "OSA", title: "kinkakuji", url: "https://www.shokoku-ji.jp/kinkakuji/" }]);
    const p = turn.proposals![0]!;
    const mine = (await owner.api.post<LibraryActivity>("/activities", { tripId: TRIP, cityCode: "OSA", title: "Kinkaku-ji" })).body;
    const res = await apply(editor.api, p.id);
    expect(res.body.proposal).toMatchObject({ status: "applied", note: `"Kinkaku-ji" is already one of Osaka's ideas; filled in missing links.`, target: { focus: [`act:${mine.id}`] } });
    const all = (await owner.api.get<LibraryActivity[]>(`/trips/${TRIP}/activities`)).body.filter((a) => a.cityCode === "OSA" && /kinkaku/i.test(a.title));
    expect(all).toMatchObject([{ id: mine.id, title: "Kinkaku-ji", url: "https://www.shokoku-ji.jp/kinkakuji/" }]);
  });

  it("adds a new idea with just the given fields when the lookup finds nothing", async () => {
    const { turn } = await propose(editor.api, [{ kind: "add_activity", cityCode: "OSA", title: "Unknown little bar" }]);
    const p = turn.proposals![0]!;
    expect(p.detail ?? null).toBeNull();
    expect((await apply(editor.api, p.id)).status).toBe(200);
    const added = (await owner.api.get<LibraryActivity[]>(`/trips/${TRIP}/activities`)).body.find((a) => a.title === "Unknown little bar")!;
    expect(added).toMatchObject({ cityCode: "OSA", placeStatus: "unplaced" });
    expect(added.website ?? null).toBeNull();
  });

  it("shows another new idea for the same city against the ideas as they are after one is applied", async () => {
    const { turn } = await propose(editor.api, [
      { kind: "add_activity", cityCode: "OSA", title: "Night market walk" },
      { kind: "add_activity", cityCode: "OSA", title: "Riverside izakaya" },
    ]);
    const [first, second] = turn.proposals!;
    // How many of Osaka's ideas a card counts as already there: the lines shown plus "N ideas unchanged".
    const existing = (p: AssistantProposal) => p.diff!.rows.filter((r) => r.before !== null).length + Number(/^(\d+)/.exec(p.diff!.more ?? "")?.[1] ?? 0);
    expect((await apply(editor.api, first!.id)).status).toBe(200);
    const thread = (await editor.api.get<AssistantThread>(`/trips/${TRIP}/assistant`)).body;
    const refreshed = thread.turns.at(-1)!.proposals!.find((p) => p.id === second!.id)!;
    expect(refreshed.status).toBe("open");
    expect(existing(refreshed)).toBe(existing(second!) + 1);
  });

  it("refuses Apply and Dismiss for viewers, strangers, the demo account and other members", async () => {
    const view = await route();
    const shenzhen = stopIn(view, "SZX");
    const { turn } = await propose(editor.api, [{ kind: "set_nights", stopId: shenzhen.id, nights: shenzhen.nights + 1 }]);
    const p: AssistantProposal = turn.proposals![0]!;

    expect((await apply(viewer.api, p.id)).status).toBe(403);
    expect((await dismiss(viewer.api, p.id)).status).toBe(403);

    const stranger = await signIn(h.app, "Proposals Stranger");
    expect((await apply(stranger.api, p.id)).status).toBe(404);

    const demo = client(h.app, (await client(h.app).post("/auth/demo")).body.token);
    const res = await apply(demo, p.id);
    expect(res.status).toBe(403);
    expect((res.body as any).error.message).toMatch(/read-only/);

    // Threads are private: the owner can't apply the editor's suggestion.
    expect((await apply(owner.api, p.id)).status).toBe(404);
    expect((await apply(client(h.app), p.id)).status).toBe(401);

    // None of that changed anything; the editor still can.
    expect(stopIn(await route(), "SZX").nights).toBe(shenzhen.nights);
    expect((await apply(editor.api, p.id)).status).toBe(200);
    expect(stopIn(await route(), "SZX").nights).toBe(shenzhen.nights + 1);
  });
});
