import type { AssistantEvent, AssistantProposal, AssistantThread, AssistantTurn } from "@gadaboo/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { eventStream } from "./event-stream";
import { afterEvent, changedThePlan, pendingAnswer, readEvent, withAnswer, type PendingAnswer } from "./pending-answer";

const thread = (turns: AssistantTurn[] = []) => ({ enabled: true, reason: null, dailyLimit: 30, usedToday: 1, canPropose: true, turns }) as AssistantThread;
const proposal = { id: "p1", kind: "add_stop", status: "open", summary: "Add Chengdu for 2 nights." } as AssistantProposal;
const answerTurn = (extra: Partial<AssistantTurn> = {}): AssistantTurn => ({ role: "assistant", text: "Chengdu fits after Chongqing.", at: "2027-01-01T10:00:00Z", ...extra });
const through = (start: PendingAnswer, events: AssistantEvent[]) => events.reduce(afterEvent, start);

afterEach(() => vi.unstubAllGlobals());

describe("the pending answer", () => {
  it("starts with the typed question and nothing back yet", () => {
    expect(pendingAnswer("Which days are free?")).toEqual({ question: "Which days are free?", listening: false, photo: null, text: "", tools: [], error: null, done: null });
  });

  it("shows the photo sent with a question", () => {
    expect(pendingAnswer("What is this?", { photo: "blob:1" })).toMatchObject({ question: "What is this?", input: "photo", photo: "blob:1", listening: false });
  });

  it("builds up from the transcript, then the text, then the finished turn", () => {
    const start = pendingAnswer("", { voice: true });
    expect(start).toMatchObject({ question: "", input: "voice", listening: true });

    const heard = afterEvent(start, { type: "transcript", text: "Add Chengdu after Chongqing" });
    expect(heard).toMatchObject({ question: "Add Chengdu after Chongqing", listening: false, text: "" });

    const looking = afterEvent(heard, { type: "tool", name: "get_route", label: "Looking at the route…" });
    const writing = through(looking, [
      { type: "text", text: "Chengdu fits " },
      { type: "text", text: "after Chongqing." },
    ]);
    expect(writing).toMatchObject({ text: "Chengdu fits after Chongqing.", tools: ["Looking at the route…"], done: null });

    const turn = answerTurn({ proposals: [proposal] });
    const done = afterEvent(writing, { type: "done", turn, usedToday: 2 });
    expect(done.done).toEqual({ turn, usedToday: 2 });
    expect(changedThePlan(done)).toBe(false);

    const next = withAnswer(thread([answerTurn({ text: "Earlier." })]), done)!;
    expect(next.usedToday).toBe(2);
    expect(next.turns).toHaveLength(3);
    // The question is what was heard, marked as a voice message, at the answer's time.
    expect(next.turns[1]).toEqual({ role: "user", text: "Add Chengdu after Chongqing", at: turn.at, input: "voice" });
    expect(next.turns[2]).toBe(turn);
    expect(next.turns[2]!.proposals).toEqual([proposal]);
  });

  it("keeps a typed question as asked, without a mark for how", () => {
    const done = through(pendingAnswer("Which days are free?"), [{ type: "done", turn: answerTurn(), usedToday: 5 }]);
    expect(withAnswer(thread(), done)!.turns[0]).toEqual({ role: "user", text: "Which days are free?", at: "2027-01-01T10:00:00Z" });
  });

  it("does not touch the events it came from", () => {
    const start = pendingAnswer("Hi");
    afterEvent(start, { type: "tool", name: "x", label: "Looking…" });
    expect(start.tools).toEqual([]);
  });

  it("says when the answer changed the plan itself", () => {
    const change = { changeSetId: "cs_1", routeId: "r1", summary: "Added Chengdu.", lines: [], diffs: [], status: "applied" as const, via: "agent" as const };
    expect(changedThePlan(through(pendingAnswer("Add Chengdu"), [{ type: "done", turn: answerTurn({ changes: [change] }), usedToday: 2 }]))).toBe(true);
    expect(changedThePlan(pendingAnswer("Add Chengdu"))).toBe(false);
  });

  it("leaves the conversation alone until the answer is done, or when there is none cached", () => {
    const before = thread();
    expect(withAnswer(before, afterEvent(pendingAnswer("Hi"), { type: "text", text: "Hel" }))).toBe(before);
    expect(withAnswer(undefined, through(pendingAnswer("Hi"), [{ type: "done", turn: answerTurn(), usedToday: 2 }]))).toBeUndefined();
  });

  it("keeps what had arrived when the Assistant gives up mid-stream", () => {
    const failed = through(pendingAnswer("Is there a train?"), [
      { type: "tool", name: "search", label: "Searching the web…" },
      { type: "text", text: "There is" },
      { type: "error", message: "Something went wrong answering that. Try again." },
    ]);
    expect(failed).toMatchObject({ text: "There is", tools: ["Searching the web…"], error: "Something went wrong answering that. Try again.", done: null });
    expect(withAnswer(thread(), failed)!.turns).toEqual([]);
  });

  it("reads an error sent mid-stream off the wire, cut across chunks", async () => {
    const chunks = ['event: text\ndata: {"type":"text","text":"There is"}\n\nevent: error\nda', 'ta: {"type":"error","message":"I couldn\'t hear anything in that."}\n\n'];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const c of chunks) controller.enqueue(new TextEncoder().encode(c));
        controller.close();
      },
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status: 200 })));
    let answer = pendingAnswer("", { voice: true });
    await eventStream("/trips/t1/assistant", { method: "POST", body: new FormData(), onFrame: ({ data }) => (answer = afterEvent(answer, readEvent(data))) });
    expect(answer).toMatchObject({ text: "There is", error: "I couldn't hear anything in that.", listening: true, done: null });
  });
});
