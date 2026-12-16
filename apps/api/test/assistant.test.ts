import type { AssistantThread, AssistantTurn, RouteView } from "@gadaboo/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { RoundRequest } from "../src/ai";
import { createScriptedAdapter, type ScriptStep } from "../src/ai/scripted";
import { client, signIn, startHarness, type Harness } from "./harness";

const TRIP = "asia-2027";
const MAIN = "route-main";
const LIMIT = 12;

/** The scripted model answers the assistant's rounds from this queue; each entry sees the request it answers. */
let steps: ((request: RoundRequest) => ScriptStep)[] = [];
const model = createScriptedAdapter();
model.script("assistant", (request) => (steps.shift() ?? (() => ({ text: "Done." })))(request));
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

/** The tool results sent back in a request, in call order. */
function toolResults(request: RoundRequest): { content: string; is_error?: boolean }[] {
  const last = request.transcript.at(-1);
  if (!last || last.role !== "tool") return [];
  return last.results.map((r) => (r.error !== undefined ? { content: r.error, is_error: true } : { content: String(r.output) }));
}

let h: Harness;
let owner: Awaited<ReturnType<typeof signIn>>;
let viewer: Awaited<ReturnType<typeof signIn>>;
let can: RouteView["stops"][number];

async function ask(api: ReturnType<typeof client>, message: string) {
  const res = await api.post(`/trips/${TRIP}/assistant`, { message });
  return { ...res, events: parseEvents(res.text) };
}

describe("trip assistant", () => {
  beforeAll(async () => {
    h = await startHarness({ modelAdapter: model, env: { ASSISTANT_DAILY_LIMIT: String(LIMIT) } });
    owner = await signIn(h.app, "Assistant Owner");
    viewer = await signIn(h.app, "Assistant Viewer");
    await owner.api.post(`/invites/${h.ownerInvite}/accept`);
    const invite = await owner.api.post(`/trips/${TRIP}/invites`, { role: "viewer" });
    await viewer.api.post(`/invites/${invite.body.token}/accept`);

    // A booked train with a reference and seat only editors may see.
    const view = (await owner.api.get<RouteView>(`/routes/${MAIN}`)).body;
    can = view.stops.find((s) => s.city.code === "CAN")!;
    const res = await owner.api.post<RouteView>(`/stops/${can.id}/legs`, {
      mode: "hsr",
      from: { kind: "station", id: "stn-shenzhen-north" },
      to: { kind: "station", id: "stn-guangzhou-south" },
      number: "G6012",
      departAt: `${can.arrive}T08:00+08:00`,
      status: "booked",
      bookingRef: "E12345678",
      seat: "07A",
      version: view.route.version,
    });
    expect(res.status).toBe(201);
  });

  afterAll(async () => {
    await h?.close();
  });

  beforeEach(() => {
    steps = [];
  });

  it("runs tools as the asking member, so a viewer's get_bookings has no booking references", async () => {
    let viewerResult = "";
    steps = [
      () => ({ call: { name: "get_bookings" } }),
      (request) => {
        viewerResult = toolResults(request)[0]!.content;
        return { text: `Guangzhou's train is booked; the hotel isn't.\n<refs>{"stopIds":["${can.id}","stop-made-up"],"cityCodes":["CAN"]}</refs>` };
      },
    ];
    const res = await ask(viewer.api, "What's still unbooked?");
    expect(res.status).toBe(200);
    expect(String(res.headers["content-type"])).toContain("text/event-stream");
    expect(viewerResult).toContain("G6012");
    expect(viewerResult).not.toContain("E12345678");
    expect(viewerResult).not.toContain("07A");
    expect(viewerResult).toContain('"canSeeBookingRefs":false');

    // The same tool as the owner does see them.
    let ownerResult = "";
    steps = [
      () => ({ call: { name: "get_bookings" } }),
      (request) => {
        ownerResult = toolResults(request)[0]!.content;
        return { text: "Booked: G6012." };
      },
    ];
    await ask(owner.api, "What's booked?");
    expect(ownerResult).toContain("E12345678");
    expect(ownerResult).toContain("07A");
  });

  it("streams text and tool activity, then a final event with checked references", async () => {
    steps = [
      () => ({ call: { name: "get_route" } }),
      () => ({ text: `You arrive in Guangzhou on ${can.arrive}.\n<refs>{"stopIds":["${can.id}","stop-made-up"],"activityIds":[],"legIds":[],"hotelIds":[],"cityCodes":["can"]}</refs>` }),
    ];
    const res = await ask(viewer.api, "When do we get to Guangzhou?");
    const kinds = res.events.map((e) => e.event);
    expect(kinds[0]).toBe("tool");
    expect(kinds.at(-1)).toBe("done");
    expect(res.events.find((e) => e.event === "tool")!.data).toEqual({ type: "tool", name: "get_route", label: "Looking at the route…" });

    const streamed = res.events.filter((e) => e.event === "text").map((e) => e.data.text).join("");
    expect(streamed).toBe(`You arrive in Guangzhou on ${can.arrive}.\n`);
    expect(streamed).not.toContain("<refs>");

    const done = res.events.at(-1)!.data as { turn: AssistantTurn; usedToday: number };
    expect(done.turn.text).toBe(`You arrive in Guangzhou on ${can.arrive}.`);
    expect(done.turn.refs).toEqual({ stopIds: [can.id], activityIds: [], legIds: [], hotelIds: [], cityCodes: ["CAN"] });
    expect(done.turn.labels!.map((l) => l.kind)).toEqual(["stop", "city"]);
    expect(done.turn.tools).toEqual(["Looking at the route…"]);
    expect(done.usedToday).toBe(2);
  });

  it("asks with the system prompt and trip snapshot as a stable prefix, the read tools, web search and a token cap", async () => {
    steps = [() => ({ text: "Hi." })];
    await ask(owner.api, "Hello?");
    const request = requests().at(-1)!;
    expect(request.outputTokens).toBe(4000);
    expect(request.effort).toBe("low");
    expect(request.instructions).toHaveLength(3);
    expect(request.instructions[1]).toContain(`${can.id} | ${can.city.name} (CAN`);
    expect(request.instructions[1]).toContain(`${MAIN} | `);
    expect(request.instructions[2]).toContain("Assistant Owner");
    const names = request.tools.map((t) => t.name);
    // The owner can edit, so it also gets change_plan (see assistant-changes.test.ts).
    expect(names).toEqual(["get_route", "get_itinerary", "search_activities", "get_bookings", "find_paths", "near", "compare_routes", "semantic_search", "search_flights", "change_plan"]);
    expect(request.tools.every((f) => f.jsonSchema.type === "object" && f.description)).toBe(true);
    expect(request.ground).toEqual(["web"]);
    // The whole answer has a deadline, which each round is told about.
    expect(request.remainingMs).toBeGreaterThan(100_000);
    expect(request.remainingMs).toBeLessThanOrEqual(120_000);
  });

  it("stores the pages web search used as the answer's citations", async () => {
    steps = [
      () => ({
        searched: true,
        sources: [
          { url: "https://example.com/visa", title: "China visa-free transit", citedText: "240 hours" },
          { url: "https://example.com/visa", title: "China visa-free transit" },
        ],
        text: "Visa-free transit is 240 hours.",
      }),
    ];
    const res = await ask(owner.api, "How long is visa-free transit in China?");
    expect(res.events.filter((e) => e.event === "tool").map((e) => e.data)).toEqual([{ type: "tool", name: "web_search", label: "Searching the web…" }]);
    const done = res.events.at(-1)!.data as { turn: AssistantTurn };
    const citation = { url: "https://example.com/visa", title: "China visa-free transit", citedText: "240 hours" };
    expect(done.turn.citations).toEqual([citation]);
    expect(done.turn.tools).toEqual(["Searching the web…"]);
    const thread = (await owner.api.get<AssistantThread>(`/trips/${TRIP}/assistant`)).body;
    expect(thread.turns.at(-1)!.citations).toEqual([citation]);
  });

  it("streams text in order across rounds, a new paragraph after the lookups", async () => {
    steps = [
      () => ({ text: "Let me check the route.", call: { name: "get_route" } }),
      () => ({ text: `You arrive in Guangzhou on ${can.arrive}.\n<refs>{"stopIds":["${can.id}"]}</refs>` }),
    ];
    const res = await ask(owner.api, "When do we get to Guangzhou?");
    expect(res.events.map((e) => e.event).filter((e, i, all) => e !== all[i - 1])).toEqual(["text", "tool", "text", "done"]);
    const streamed = res.events.filter((e) => e.event === "text").map((e) => e.data.text).join("");
    expect(streamed).toBe(`Let me check the route.\n\nYou arrive in Guangzhou on ${can.arrive}.\n`);
    const done = res.events.at(-1)!.data as { turn: AssistantTurn };
    expect(done.turn.text).toBe(`Let me check the route.\n\nYou arrive in Guangzhou on ${can.arrive}.`);
    expect(done.turn.refs?.stopIds).toEqual([can.id]);
  });

  it("stops at 8 tool calls per question and asks for an answer with tools off", async () => {
    const busy = () => ({
      calls: [
        { name: "get_route" },
        { name: "find_paths", args: { from: "CTU", to: "CKG", mode: "rail" } },
        { name: "get_itinerary", args: { from: "2027-05-01", to: "2027-05-31" } },
      ],
    });
    steps = [busy, busy, busy, () => ({ text: "Here's what I found." })];
    const res = await ask(owner.api, "Tell me everything.");
    expect(res.events.filter((e) => e.event === "tool")).toHaveLength(8);
    const sent = requests().slice(-4);
    // Third round: two calls run, the third is refused; the next request turns tools off.
    expect(toolResults(sent[3]!).map((r) => Boolean(r.is_error))).toEqual([false, false, true]);
    expect(toolResults(sent[3]!)[2]!.content).toMatch(/limit of 8 lookups/);
    // The model's turn goes back unchanged, before the answers to its calls.
    const modelTurn = sent[3]!.transcript.at(-2)!;
    expect(modelTurn.role).toBe("model");
    if (modelTurn.role !== "model") return;
    expect(modelTurn.calls.map((c) => c.name)).toEqual(["get_route", "find_paths", "get_itinerary"]);
    expect(modelTurn.carry).toBeDefined();
    // Each answer names its call.
    const last = sent[3]!.transcript.at(-1)!;
    expect(last.role === "tool" && last.results.map((r) => r.name)).toEqual(["get_route", "find_paths", "get_itinerary"]);
    expect(sent.map((r) => r.toolChoice)).toEqual(["auto", "auto", "auto", "none"]);
    expect(res.events.at(-1)!.data.turn.text).toBe("Here's what I found.");
  });

  it("reports bad tool input to the model instead of running it", async () => {
    let result: { content: string; is_error?: boolean } | undefined;
    steps = [
      () => ({ call: { name: "near", args: { lat: 35.7, lon: 139.7, km: 9000 } } }),
      (request) => {
        result = toolResults(request)[0];
        return { text: "That radius is too big." };
      },
    ];
    const res = await ask(owner.api, "What's within 9000 km?");
    expect(result?.is_error).toBe(true);
    expect(result?.content).toMatch(/The arguments didn't fit near: km/);
    expect(res.events.filter((e) => e.event === "tool")).toEqual([]);
  });

  it("keeps what streamed when the model declines part-way, with the reason", async () => {
    steps = [() => ({ text: "Here is the first part", finish: "refused" })];
    const res = await ask(owner.api, "Something it won't answer");
    expect(res.events.some((e) => e.event === "error")).toBe(false);
    const done = res.events.at(-1)!.data as { turn: AssistantTurn };
    expect(done.turn).toMatchObject({ text: "Here is the first part", error: "The assistant couldn't help with that question." });

    steps = [() => ({ text: "", finish: "refused" })];
    const refused = await ask(owner.api, "Something it won't answer at all");
    expect(refused.events.find((e) => e.event === "error")!.data).toEqual({ type: "error", message: "The assistant couldn't help with that question." });

    steps = [() => ({ text: "A long", finish: "cut_off" })];
    expect((await ask(owner.api, "Long one")).events.at(-1)!.data.turn.error).toBe("The answer was cut off. Try a narrower question.");
  });

  it("says when the model is busy or answers nothing", async () => {
    steps = [() => ({ fail: "busy" })];
    const busy = await ask(owner.api, "Busy?");
    expect(busy.events.find((e) => e.event === "error")!.data.message).toBe("The assistant is busy right now. Try again in a minute.");
    expect(busy.events.at(-1)!.data.turn).toMatchObject({ text: "", error: "The assistant is busy right now. Try again in a minute." });

    // Only references, no words: nothing to show.
    steps = [() => ({ text: '<refs>{"stopIds":[]}</refs>' })];
    const empty = await ask(owner.api, "Anything?");
    expect(empty.events.find((e) => e.event === "error")!.data.message).toBe("No answer came back. Try asking again.");
  });

  it("keeps a private thread per member, sends earlier turns back, and clears it", async () => {
    const mine = (await viewer.api.get<AssistantThread>(`/trips/${TRIP}/assistant`)).body;
    expect(mine).toMatchObject({ enabled: true, reason: null, dailyLimit: LIMIT, usedToday: 2 });
    expect(mine.turns.map((t) => t.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(mine.turns[0]!.text).toBe("What's still unbooked?");
    const theirs = (await owner.api.get<AssistantThread>(`/trips/${TRIP}/assistant`)).body;
    expect(theirs.turns.some((t) => t.text === "What's still unbooked?")).toBe(false);

    steps = [() => ({ text: "Same answer as before." })];
    await ask(viewer.api, "And again?");
    const history = requests().at(-1)!.transcript;
    expect(history[0]).toEqual({ role: "member", parts: ["What's still unbooked?"] });
    expect(history[1]!.role).toBe("model");
    expect(history.at(-1)).toEqual({ role: "member", parts: ["And again?"] });

    expect((await viewer.api.del(`/trips/${TRIP}/assistant`)).status).toBe(204);
    const cleared = (await viewer.api.get<AssistantThread>(`/trips/${TRIP}/assistant`)).body;
    expect(cleared.turns).toEqual([]);
    // Clearing doesn't give questions back.
    expect(cleared.usedToday).toBe(3);
  });

  it("returns a friendly 429 once a member reaches the daily limit", async () => {
    const asker = await signIn(h.app, "Assistant Limit");
    const invite = await owner.api.post(`/trips/${TRIP}/invites`, { role: "editor" });
    await asker.api.post(`/invites/${invite.body.token}/accept`);
    for (let i = 0; i < LIMIT; i++) expect((await ask(asker.api, `Question ${i}`)).status).toBe(200);
    const res = await asker.api.post(`/trips/${TRIP}/assistant`, { message: "One more?" });
    expect(res.status).toBe(429);
    // The AI budget's 429: ASSISTANT_DAILY_LIMIT still sets the agent turns, and the web can tell when it resets.
    expect(res.body.error).toMatchObject({ code: "ai_limit", details: { kind: "agent", limit: LIMIT } });
    expect(res.body.error.message).toContain("daily limit");
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
  });

  it("is off for the demo account, which gets a friendly 403", async () => {
    const demo = client(h.app, (await client(h.app).post("/auth/demo")).body.token);
    const res = await demo.post(`/trips/demo-trip/assistant`, { message: "Hi" });
    expect(res.status).toBe(403);
    expect(res.body.error.message).toMatch(/off for the demo account/);
    expect((await demo.del(`/trips/demo-trip/assistant`)).status).toBe(403);
    const thread = (await demo.get<AssistantThread>(`/trips/demo-trip/assistant`)).body;
    expect(thread).toMatchObject({ enabled: false, reason: "demo", turns: [] });
  });

  it("refuses strangers and empty questions", async () => {
    const stranger = await signIn(h.app, "Assistant Stranger");
    expect((await stranger.api.post(`/trips/${TRIP}/assistant`, { message: "Hi" })).status).toBe(404);
    expect((await stranger.api.get(`/trips/${TRIP}/assistant`)).status).toBe(404);
    expect((await owner.api.post(`/trips/${TRIP}/assistant`, { message: "   " })).status).toBe(400);
    expect((await owner.api.post(`/trips/${TRIP}/assistant`, { message: "x".repeat(2001) })).status).toBe(400);
    expect((await client(h.app).post(`/trips/${TRIP}/assistant`, { message: "Hi" })).status).toBe(401);
  });
});

describe("trip assistant switched off", () => {
  let off: Harness;

  beforeAll(async () => {
    // The kill switch wins even when a model is available. Without a model
    // (no Google Cloud project or Gemini key), the assistant is off the same way.
    off = await startHarness({ modelAdapter: createScriptedAdapter(), env: { ASSISTANT_ENABLED: "false" } });
  });

  afterAll(async () => {
    await off?.close();
  });

  it("answers 503 to questions and tells the panel it's off", async () => {
    const member = await signIn(off.app, "Off Owner");
    await member.api.post(`/invites/${off.ownerInvite}/accept`);
    const res = await member.api.post(`/trips/${TRIP}/assistant`, { message: "Hi" });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("unavailable");
    const thread = (await member.api.get<AssistantThread>(`/trips/${TRIP}/assistant`)).body;
    expect(thread).toMatchObject({ enabled: false, reason: "off" });
  });
});
