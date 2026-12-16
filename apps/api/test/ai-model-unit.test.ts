/**
 * The Model's loop on the scripted adapter: tools, budgets, answer checking, the deadline and retries. No network.
 */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod/v4";
import { createModel, ModelError, RoundFailure, tool, ToolError, type ModelAdapter, type ModelEvent, type RoundRequest, type Tool, type TranscriptEntry } from "../src/ai";
import { createScriptedAdapter } from "../src/ai/scripted";
import { limitReached, TOOL_FAILED } from "../src/ai/runner";

const echo = tool({
  name: "echo",
  description: "Says it back.",
  input: z.object({ say: z.string() }),
  label: ({ say }) => `Echoing ${say}`,
  run: async ({ say }) => ({ said: say }),
});

const toolTurn = (req: RoundRequest) => req.transcript.at(-1) as Extract<TranscriptEntry, { role: "tool" }>;

describe("the tool loop", () => {
  it("runs the calls, sends every result back with the model's turn and its carry unchanged, then answers", async () => {
    const scripted = createScriptedAdapter();
    scripted.script("planner", [
      {
        text: "Let me check.",
        calls: [
          { id: "a", name: "echo", args: { say: "one" } },
          { id: "b", name: "echo", args: { say: "two" } },
        ],
        carry: { signature: "keep-me" },
      },
      { answer: { done: true } },
    ]);
    const events: ModelEvent[] = [];
    const answer = await createModel(scripted).answer({
      purpose: "planner",
      instructions: ["Be brief.", "Stable first."],
      input: "Go",
      output: z.object({ done: z.boolean() }),
      tools: [echo],
      on: (e) => events.push(e),
    });
    expect(answer).toMatchObject({ value: { done: true }, rounds: 2, toolCalls: 2, text: 'Let me check.\n\n{"done":true}' });
    const [first, second] = scripted.requests("planner");
    expect(first!.transcript).toEqual([{ role: "member", parts: ["Go"] }]);
    expect(first!.tools.map((t) => t.name)).toEqual(["echo"]);
    expect(first!.tools[0]!.jsonSchema).toMatchObject({ type: "object", required: ["say"] });
    expect(first!.outputJsonSchema).toMatchObject({ type: "object", properties: { done: { type: "boolean" } } });
    expect(second!.transcript.slice(1)).toEqual([
      {
        role: "model",
        text: "Let me check.",
        calls: [
          { id: "a", name: "echo", args: { say: "one" } },
          { id: "b", name: "echo", args: { say: "two" } },
        ],
        carry: { signature: "keep-me" },
      },
      {
        role: "tool",
        results: [
          { id: "a", name: "echo", output: { said: "one" } },
          { id: "b", name: "echo", output: { said: "two" } },
        ],
      },
    ]);
    expect(events.filter((e) => e.type === "tool")).toEqual([
      { type: "tool", name: "echo", label: "Echoing one" },
      { type: "tool", name: "echo", label: "Echoing two" },
    ]);
    expect(events.filter((e) => e.type === "request").map((e) => (e as { round: number }).round)).toEqual([0, 1]);
    // Text streams in pieces as it comes.
    expect(
      events
        .filter((e) => e.type === "text")
        .map((e) => (e as { text: string }).text)
        .join(""),
    ).toBe('Let me check.{"done":true}');
    expect(events.filter((e) => e.type === "round")).toHaveLength(2);
  });

  it("gives back history, then the input with its attachments", async () => {
    const scripted = createScriptedAdapter();
    scripted.script("inbox", [{ text: "ok" }]);
    await createModel(scripted).answer({
      purpose: "inbox",
      instructions: ["x"],
      history: [
        { role: "member", text: "Hi" },
        { role: "model", text: "Hello" },
      ],
      input: ["Read this", { mediaType: "application/pdf", data: "UERG", name: "t.pdf" }],
      output: "text",
    });
    expect(scripted.requests("inbox")[0]!.transcript).toEqual([
      { role: "member", parts: ["Hi"] },
      { role: "model", text: "Hello", calls: [] },
      { role: "member", parts: ["Read this", { mediaType: "application/pdf", data: "UERG", name: "t.pdf" }] },
    ]);
  });
});

describe("budgets", () => {
  it("answers spare calls with the limit once the tool calls are spent, then turns tools off", async () => {
    const run = vi.fn(async () => "ran");
    const scripted = createScriptedAdapter();
    scripted.script("assistant", [
      { calls: [{ name: "count", args: {} }, { name: "count", args: {} }, { name: "count", args: {} }] },
      { text: "Done." },
    ]);
    const answer = await createModel(scripted).answer({
      purpose: "assistant",
      instructions: [],
      input: "Go",
      output: "text",
      tools: [tool({ name: "count", description: "", input: z.object({}), run })],
      limits: { toolCalls: 2 },
    });
    expect(answer.toolCalls).toBe(2);
    expect(run).toHaveBeenCalledTimes(2);
    const [first, second] = scripted.requests("assistant");
    expect(first!.toolChoice).toBe("auto");
    expect(toolTurn(second!).results.map((r) => r.error ?? r.output)).toEqual(["ran", "ran", limitReached(2)]);
    expect(second!.toolChoice).toBe("none");
  });

  it("always turns tools off on the last round, and never runs calls the model makes anyway", async () => {
    const run = vi.fn(async () => "ran");
    const scripted = createScriptedAdapter();
    scripted.script("planner", [{ call: { name: "count" } }, { text: '{"ok":1}', call: { name: "count" } }]);
    const answer = await createModel(scripted).answer({
      purpose: "planner",
      instructions: [],
      input: "Go",
      output: z.object({ ok: z.number() }),
      tools: [tool({ name: "count", description: "", input: z.object({}), run })],
      limits: { rounds: 2 },
    });
    expect(answer.value).toEqual({ ok: 1 });
    expect(scripted.requests("planner").map((r) => r.toolChoice)).toEqual(["auto", "none"]);
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("tools", () => {
  it("checks the arguments first: bad ones go back to the model and never reach run", async () => {
    const run = vi.fn(async () => "ran");
    const scripted = createScriptedAdapter();
    scripted.script("planner", [{ calls: [{ id: "x", name: "add", args: { n: "three" } }, { id: "y", name: "nope", args: {} }] }, { text: "ok" }]);
    await createModel(scripted).answer({
      purpose: "planner",
      instructions: [],
      input: "Go",
      output: "text",
      tools: [tool({ name: "add", description: "", input: z.object({ n: z.number() }), run })],
    });
    expect(run).not.toHaveBeenCalled();
    const results = toolTurn(scripted.requests("planner")[1]!).results;
    expect(results[0]).toMatchObject({ id: "x", name: "add" });
    expect(results[0]!.error).toMatch(/^The arguments didn't fit add: n:/);
    expect(results[1]).toEqual({ id: "y", name: "nope", error: "There is no tool called nope." });
  });

  it("shows the model a ToolError's message, and only a generic line (logged) for anything else", async () => {
    const log = { info: vi.fn(), warn: vi.fn() };
    const scripted = createScriptedAdapter();
    scripted.script("planner", [{ calls: [{ name: "told" }, { name: "broke" }] }, { text: "ok" }]);
    await createModel(scripted, { log }).answer({
      purpose: "planner",
      instructions: [],
      input: "Go",
      output: "text",
      tools: [
        tool({ name: "told", description: "", input: z.object({}), run: async () => Promise.reject(new ToolError("Search for it first.")) }),
        tool({ name: "broke", description: "", input: z.object({}), run: async () => Promise.reject(new Error("secret database detail")) }),
      ],
    });
    expect(toolTurn(scripted.requests("planner")[1]!).results.map((r) => r.error)).toEqual(["Search for it first.", TOOL_FAILED]);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn.mock.calls[0]![0]).toMatchObject({ tool: "broke", purpose: "planner" });
  });

  it("doesn't log a lookup that failed because the caller stopped", async () => {
    const log = { info: vi.fn(), warn: vi.fn() };
    const controller = new AbortController();
    const scripted = createScriptedAdapter();
    scripted.script("assistant", [{ calls: [{ name: "browse" }] }, { text: "ok" }]);
    const pending = createModel(scripted, { log }).answer({
      purpose: "assistant",
      instructions: [],
      input: "Go",
      output: "text",
      signal: controller.signal,
      tools: [
        tool({
          name: "browse",
          description: "",
          input: z.object({}),
          run: async () => {
            controller.abort();
            throw new Error("browser has been closed");
          },
        }),
      ],
    });
    await expect(pending).rejects.toMatchObject({ reason: "aborted" });
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("runs calls side by side, and exclusive ones alone afterwards, in call order", async () => {
    const timeline: string[] = [];
    const slow = (name: string, exclusive = false) =>
      tool({
        name,
        description: "",
        input: z.object({}),
        exclusive,
        run: async () => {
          timeline.push(`${name} start`);
          await new Promise((r) => setTimeout(r, 15));
          timeline.push(`${name} end`);
          return name;
        },
      });
    const scripted = createScriptedAdapter();
    scripted.script("assistant", [{ calls: [{ name: "a" }, { name: "w1" }, { name: "b" }, { name: "w2" }] }, { text: "ok" }]);
    await createModel(scripted).answer({ purpose: "assistant", instructions: [], input: "Go", output: "text", tools: [slow("a"), slow("w1", true), slow("b"), slow("w2", true)] });
    expect(timeline).toEqual(["a start", "b start", "a end", "b end", "w1 start", "w1 end", "w2 start", "w2 end"]);
    // Results still line up with the calls.
    expect(toolTurn(scripted.requests("assistant")[1]!).results.map((r) => r.output)).toEqual(["a", "w1", "b", "w2"]);
  });
});

describe("the answer", () => {
  const ask = async (steps: Parameters<ReturnType<typeof createScriptedAdapter>["script"]>[1], tools: Tool<any>[] = [echo]) => {
    const scripted = createScriptedAdapter();
    scripted.script("lookup", steps);
    return createModel(scripted).answer({ purpose: "lookup", instructions: [], input: "Go", output: z.object({ a: z.number() }), tools });
  };

  it("reads JSON in a ```json fence or with prose around it", async () => {
    expect((await ask([{ text: '```json\n{"a": 1}\n```' }])).value).toEqual({ a: 1 });
    expect((await ask([{ text: 'Here it is: {"a": 2} Enjoy.' }])).value).toEqual({ a: 2 });
  });

  it("is unreadable when it isn't JSON or doesn't fit, and empty when blank", async () => {
    await expect(ask([{ text: "no json here" }])).rejects.toMatchObject({ reason: "unreadable" });
    const wrong = await ask([{ answer: { a: "one" } }]).catch((e: ModelError) => e);
    expect(wrong).toBeInstanceOf(ModelError);
    expect(wrong).toMatchObject({ reason: "unreadable", detail: expect.stringMatching(/^a:/) });
    await expect(ask([{ text: "  " }])).rejects.toMatchObject({ reason: "empty" });
  });

  it("stops on a refusal or a malformed turn, and never runs the tools of a cut-off one", async () => {
    const run = vi.fn(async () => "ran");
    const counted = tool({ name: "echo", description: "", input: z.object({}), run });
    await expect(ask([{ finish: "refused" }])).rejects.toMatchObject({ reason: "refused" });
    await expect(ask([{ finish: "malformed" }])).rejects.toMatchObject({ reason: "malformed" });
    const cut = await ask([{ text: "Half", call: { name: "echo" }, finish: "cut_off" }], [counted]).catch((e: ModelError) => e);
    expect(cut).toMatchObject({ reason: "cut_off", partialText: "Half" });
    expect(run).not.toHaveBeenCalled();
  });
});

describe("the deadline", () => {
  it("tells each round the time left, and times out when it passes", async () => {
    const scripted = createScriptedAdapter();
    scripted.script("planner", [{ call: { name: "echo", args: { say: "x" } } }, { delayMs: 1_000, text: "late" }]);
    const deadline = Date.now() + 80;
    const before = Date.now();
    const error = await createModel(scripted)
      .answer({ purpose: "planner", instructions: [], input: "Go", output: "text", tools: [echo], deadline })
      .catch((e: ModelError) => e);
    expect(error).toBeInstanceOf(ModelError);
    expect(error).toMatchObject({ reason: "timeout" });
    expect(Date.now() - before).toBeLessThan(800);
    const [first, second] = scripted.requests("planner");
    expect(first!.remainingMs).toBeLessThanOrEqual(deadline - before);
    expect(first!.remainingMs).toBeGreaterThan(0);
    expect(second!.remainingMs).toBeLessThanOrEqual(first!.remainingMs!);
  });

  it("times out at once when the deadline has passed, and stops when the caller aborts", async () => {
    const scripted = createScriptedAdapter();
    scripted.script("planner", [{ text: "ok" }]);
    await expect(createModel(scripted).answer({ purpose: "planner", instructions: [], input: "Go", output: "text", deadline: Date.now() - 1 })).rejects.toMatchObject({
      reason: "timeout",
    });
    expect(scripted.requests("planner")).toHaveLength(0);
    const controller = new AbortController();
    scripted.script("planner", [{ delayMs: 1_000, text: "late" }]);
    const pending = createModel(scripted).answer({ purpose: "planner", instructions: [], input: "Go", output: "text", signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ reason: "aborted" });
  });
});

describe("retries", () => {
  it("sends a retryable failure again once, and only once", async () => {
    const scripted = createScriptedAdapter();
    scripted.script("inbox", [{ fail: "unavailable", retryable: true }, { text: "ok" }]);
    expect((await createModel(scripted).answer({ purpose: "inbox", instructions: [], input: "Go", output: "text" })).value).toBe("ok");
    expect(scripted.requests("inbox")).toHaveLength(2);

    scripted.script("inbox", [{ fail: "unavailable", retryable: true, message: "socket hang up" }, { fail: "unavailable", retryable: true, message: "socket hang up" }, { text: "ok" }]);
    await expect(createModel(scripted).answer({ purpose: "inbox", instructions: [], input: "Go", output: "text" })).rejects.toMatchObject({
      reason: "unavailable",
      message: "socket hang up",
    });
    expect(scripted.requests("inbox")).toHaveLength(2);

    scripted.script("inbox", [{ fail: "busy" }, { text: "ok" }]);
    await expect(createModel(scripted).answer({ purpose: "inbox", instructions: [], input: "Go", output: "text" })).rejects.toMatchObject({ reason: "busy" });
    expect(scripted.requests("inbox")).toHaveLength(1);
  });

  it("never sends again once part of the answer went out", async () => {
    let calls = 0;
    const adapter: ModelAdapter = {
      async round(_request, _signal, onText) {
        calls++;
        onText("Hel");
        throw new RoundFailure("unavailable", { retryable: true });
      },
    };
    const error = await createModel(adapter)
      .answer({ purpose: "assistant", instructions: [], input: "Go", output: "text" })
      .catch((e: ModelError) => e);
    expect(error).toMatchObject({ reason: "unavailable" });
    expect(calls).toBe(1);
  });

  it("names a purpose nobody scripted", async () => {
    await expect(createModel(createScriptedAdapter()).answer({ purpose: "lookup", instructions: [], input: "Go", output: "text" })).rejects.toThrow(/no script for "lookup"/);
  });
});

describe("grounding", () => {
  it("collects sources and places once each, and reports a turned-down feature once", async () => {
    const scripted = createScriptedAdapter();
    const source = { url: "https://a.example/", title: "A" };
    scripted.script("lookup", [
      { call: { name: "echo", args: { say: "x" } }, sources: [source], places: [{ title: "P", url: "https://maps.google.com/?cid=1" }], degraded: ["Google Maps grounding"] },
      { text: "ok", sources: [source, { kind: "page", url: "https://b.example/" }], degraded: ["Google Maps grounding"] },
    ]);
    const events: ModelEvent[] = [];
    const answer = await createModel(scripted).answer({
      purpose: "lookup",
      instructions: [],
      input: "Go",
      output: "text",
      tools: [echo],
      ground: ["web", "maps"],
      on: (e) => events.push(e),
    });
    expect(answer.sources.map((s) => s.url)).toEqual(["https://a.example/", "https://b.example/"]);
    expect(answer.places).toEqual([{ title: "P", url: "https://maps.google.com/?cid=1", placeId: null }]);
    expect(events.filter((e) => e.type === "degraded")).toEqual([{ type: "degraded", feature: "Google Maps grounding" }]);
    expect(events.filter((e) => e.type === "source")).toHaveLength(2);
    expect(events.filter((e) => e.type === "searching")).toEqual([{ type: "searching", round: 0 }, { type: "searching", round: 1 }]);
    expect(scripted.requests("lookup")[0]!.ground).toEqual(["web", "maps"]);
  });
});
