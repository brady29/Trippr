/**
 * What every ModelAdapter promises the Model, run against each adapter: the scripted one tests use, and Gemini and
 * Claude with a stub in place of each SDK. A driver sets each adapter up to play the same scene its own way.
 */
import type { GenerateContentParameters } from "@google/genai";
import { describe, expect, it } from "vitest";
import { z } from "zod/v4";
import { createModel, tool, type ModelAdapter, type RoundReply, type RoundRequest } from "../src/ai";
import { createClaudeAdapter } from "../src/ai/anthropic";
import { createGeminiAdapter } from "../src/ai/gemini";
import { createScriptedAdapter, type ScriptStep } from "../src/ai/scripted";
import type { Finish } from "../src/ai/model";
import { answer, badRequest, billing, stub, type Reply } from "./gemini-stub";
import { claudeStub, message, textBlock, type ClaudeReply } from "./claude-stub";

type Scene =
  | { kind: "finish"; finish: Finish }
  | { kind: "calls" }
  | { kind: "text"; text: string }
  | { kind: "grounded" }
  | { kind: "turned_down"; status: 400 | 403 };

interface Made {
  adapter: ModelAdapter;
  /** The model turn as the adapter received it back in request `i`, and as it first came from the model. */
  sentTurn(i: number): unknown;
  firstTurn(): unknown;
  /** The tool results request `i` carried, as sent. */
  sentResults(i: number): { id?: string; name: string }[];
}

interface Driver {
  name: string;
  make(scenes: Scene[]): Made;
  /** What the "grounded" scene reports, when the provider's grounding differs (Claude has no map places). */
  grounded?: Pick<RoundReply, "sources" | "places">;
}

const CALLS = [
  { id: "c1", name: "echo", args: { say: "one" } },
  { id: "c2", name: "echo", args: { say: "two" } },
];

const scripted: Driver = {
  name: "scripted",
  make(scenes) {
    const model = createScriptedAdapter();
    const steps: ScriptStep[] = scenes.map((s): ScriptStep => {
      switch (s.kind) {
        case "finish":
          return { text: "x", finish: s.finish };
        case "calls":
          return { calls: CALLS, carry: { turn: "first" } };
        case "text":
          return { text: s.text };
        case "grounded":
          return {
            text: "ok",
            searched: true,
            sources: [
              { kind: "web", url: "https://www.example.com/page", title: "Example", site: "https://example.com/" },
              { kind: "maps", url: "https://maps.google.com/?cid=7", title: "Somewhere" },
              { kind: "page", url: "https://read.example.com/" },
            ],
            places: [{ title: "Somewhere", url: "https://maps.google.com/?cid=7", placeId: "places/7" }],
          };
        case "turned_down":
          return { text: "ok", degraded: ["Google Maps grounding"] };
      }
    });
    model.script("lookup", steps);
    const modelTurn = (req: RoundRequest | undefined) => req?.transcript.find((t) => t.role === "model");
    return {
      adapter: model,
      sentTurn: (i) => (modelTurn(model.requests("lookup")[i]) as { carry?: unknown } | undefined)?.carry,
      firstTurn: () => ({ turn: "first" }),
      sentResults: (i) => {
        const last = model.requests("lookup")[i]?.transcript.at(-1);
        return last?.role === "tool" ? last.results.map((r) => ({ id: r.id, name: r.name })) : [];
      },
    };
  },
};

const callParts = CALLS.map((c, i) => ({ functionCall: c, thoughtSignature: `sig-${i}` }));

const gemini: Driver = {
  name: "Gemini",
  make(scenes) {
    let turnedDown = false;
    const finishReason: Record<Finish, string> = { done: "STOP", refused: "SAFETY", cut_off: "MAX_TOKENS", malformed: "MALFORMED_FUNCTION_CALL" };
    const replies: Reply[] = scenes.flatMap((s): Reply[] => {
      switch (s.kind) {
        case "finish":
          return [{ candidates: [{ content: { role: "model", parts: [{ text: "x" }] }, finishReason: finishReason[s.finish] as never }] }];
        case "calls":
          return [{ candidates: [{ content: { role: "model", parts: callParts }, finishReason: "STOP" as never }] }];
        case "text":
          return [answer(s.text)];
        case "grounded":
          return [
            answer("ok", {
              groundingMetadata: {
                webSearchQueries: ["somewhere"],
                groundingChunks: [
                  { web: { uri: "https://www.example.com/page", title: "Example", domain: "example.com" } },
                  { maps: { uri: "https://maps.google.com/?cid=7", title: "Somewhere", placeId: "places/7" } },
                ],
              },
              urlContextMetadata: { urlMetadata: [{ retrievedUrl: "https://read.example.com/", urlRetrievalStatus: "URL_RETRIEVAL_STATUS_SUCCESS" }] },
            }),
          ];
        case "turned_down": {
          // Turned down the first time only: the requests after it go without the feature.
          const first = !turnedDown;
          turnedDown = true;
          return first ? [s.status === 400 ? badRequest() : billing(), answer("ok")] : [answer("ok")];
        }
      }
    });
    const { gemini: client, sent } = stub(replies);
    const contents = (i: number) => (sent[i] as GenerateContentParameters | undefined)?.contents as { role: string; parts: Record<string, any>[] }[] | undefined;
    return {
      adapter: createGeminiAdapter(client, { models: { assistant: "m", planner: "m", inbox: "m", lookup: "m-lookup", seed: "m", camera: "m", guide: "m", taste: "m" } }),
      sentTurn: (i) => contents(i)?.find((c) => c.role === "model")?.parts,
      firstTurn: () => callParts,
      sentResults: (i) => (contents(i)?.at(-1)?.parts ?? []).filter((p) => p.functionResponse).map((p) => ({ id: p.functionResponse.id, name: p.functionResponse.name })),
    };
  },
};


const claudeCallBlocks = [
  { type: "thinking", thinking: "", signature: "sig-0" },
  ...CALLS.map((c) => ({ type: "tool_use", id: c.id, name: c.name, input: c.args })),
];

const claude: Driver = {
  name: "Claude",
  make(scenes) {
    const stop: Record<Finish, "end_turn" | "refusal" | "max_tokens" | "tool_use"> = { done: "end_turn", refused: "refusal", cut_off: "max_tokens", malformed: "tool_use" };
    const replies: ClaudeReply[] = scenes.map((s): ClaudeReply => {
      switch (s.kind) {
        case "finish":
          // A tool call whose input isn't an object is the malformed case.
          return s.finish === "malformed"
            ? message([textBlock("x"), { type: "tool_use", id: "bad", name: "echo", input: "oops" } as never], "tool_use")
            : message([textBlock("x")], stop[s.finish]);
        case "calls":
          return message(claudeCallBlocks as never, "tool_use");
        case "text":
          return message([textBlock(s.text)]);
        case "grounded":
          return message([
            { type: "server_tool_use", id: "s1", name: "web_search", input: { query: "somewhere" } },
            { type: "web_search_tool_result", tool_use_id: "s1", content: [{ type: "web_search_result", url: "https://www.example.com/page", title: "Example", encrypted_content: "e", page_age: null }] },
            { type: "server_tool_use", id: "s2", name: "web_fetch", input: { url: "https://read.example.com/" } },
            { type: "web_fetch_tool_result", tool_use_id: "s2", content: { type: "web_fetch_result", url: "https://read.example.com/", retrieved_at: null, content: { type: "document", source: { type: "text", media_type: "text/plain", data: "" }, title: null, citations: null } } },
            textBlock("ok", [{ type: "web_search_result_location", url: "https://www.example.com/page", title: "Example", cited_text: "ok", encrypted_index: "i" }]),
          ] as never);
        case "turned_down":
          // Claude has no map grounding: the adapter reports it once per purpose and asks without it.
          return message([textBlock("ok")]);
      }
    });
    const { claude: client, sent } = claudeStub(replies);
    const messages = (i: number) => sent[i]?.messages as { role: string; content: Record<string, any>[] }[] | undefined;
    const names = new Map(CALLS.map((c) => [c.id, c.name]));
    return {
      adapter: createClaudeAdapter(client, { models: { assistant: "m", planner: "m", inbox: "m", lookup: "m-lookup", seed: "m", camera: "m", guide: "m", taste: "m" } }),
      sentTurn: (i) => messages(i)?.find((m) => m.role === "assistant")?.content,
      firstTurn: () => claudeCallBlocks,
      // Claude pairs a result with its call by id alone.
      sentResults: (i) => (messages(i)?.at(-1)?.content ?? []).filter((b) => b.type === "tool_result").map((b) => ({ id: b.tool_use_id, name: names.get(b.tool_use_id) ?? "?" })),
    };
  },
  grounded: {
    sources: [
      { kind: "web", url: "https://www.example.com/page", direct: true, title: "Example", site: "https://example.com/", citedText: "ok" },
      { kind: "page", url: "https://read.example.com/", direct: true, title: null, site: null, citedText: null },
    ],
    places: [],
  },
};

const request = (over: Partial<RoundRequest> = {}): RoundRequest => ({
  purpose: "lookup",
  instructions: ["Find it."],
  transcript: [{ role: "member", parts: ["Where?"] }],
  tools: [],
  toolChoice: "auto",
  ground: ["web", "maps", "pages"],
  outputJsonSchema: null,
  effort: null,
  outputTokens: 1000,
  remainingMs: null,
  ...over,
});

const roundOf = (adapter: ModelAdapter, over: Partial<RoundRequest> = {}) => {
  const texts: string[] = [];
  return adapter.round(request(over), new AbortController().signal, (t) => texts.push(t)).then((reply): RoundReply & { streamed: string } => ({ ...reply, streamed: texts.join("") }));
};

describe.each([scripted, gemini, claude])("ModelAdapter contract: $name", (driver) => {
  it("maps how a round ended to done, refused, cut off or malformed", async () => {
    for (const finish of ["done", "refused", "cut_off", "malformed"] as const) {
      const { adapter } = driver.make([{ kind: "finish", finish }]);
      expect((await roundOf(adapter)).finish).toBe(finish);
    }
  });

  it("streams the text it returns", async () => {
    const { adapter } = driver.make([{ kind: "text", text: "Hello there, this is a longer answer." }]);
    const reply = await roundOf(adapter);
    expect(reply.text).toBe("Hello there, this is a longer answer.");
    expect(reply.streamed).toBe(reply.text);
    expect(reply.calls).toEqual([]);
  });

  it("gives calls with their ids, and takes back its turn unchanged with one result per call id", async () => {
    const made = driver.make([{ kind: "calls" }, { kind: "text", text: "Done." }]);
    const echo = tool({ name: "echo", description: "", input: z.object({ say: z.string() }), run: async ({ say }) => say });
    const answer = await createModel(made.adapter).answer({ purpose: "lookup", instructions: ["x"], input: "Go", output: "text", tools: [echo] });
    expect(answer.text).toBe("Done.");
    expect(answer.toolCalls).toBe(2);
    expect(made.sentTurn(1)).toEqual(made.firstTurn());
    expect(made.sentResults(1)).toEqual([
      { id: "c1", name: "echo" },
      { id: "c2", name: "echo" },
    ]);
  });

  it("reports the sources and places grounding showed", async () => {
    const { adapter } = driver.make([{ kind: "grounded" }]);
    const reply = await roundOf(adapter);
    expect(reply.searched).toBe(true);
    const expected = driver.grounded ?? {
      sources: [
        { kind: "web", url: "https://www.example.com/page", direct: true, title: "Example", site: "https://example.com/", citedText: null },
        { kind: "maps", url: "https://maps.google.com/?cid=7", direct: true, title: "Somewhere", site: null, citedText: null },
        { kind: "page", url: "https://read.example.com/", direct: true, title: null, site: null, citedText: null },
      ],
      places: [{ title: "Somewhere", url: "https://maps.google.com/?cid=7", placeId: "places/7" }],
    };
    expect(reply.sources).toEqual(expected.sources);
    expect(reply.places).toEqual(expected.places);
  });

  for (const status of [400, 403] as const) {
    it(`goes on without grounding turned down with a ${status}, reports it once, and remembers it`, async () => {
      const { adapter } = driver.make([
        { kind: "turned_down", status },
        { kind: "turned_down", status },
      ]);
      const first = await roundOf(adapter);
      expect(first).toMatchObject({ text: "ok", degraded: ["Google Maps grounding"] });
      const second = await roundOf(adapter);
      expect(second).toMatchObject({ text: "ok", degraded: [] });
    });
  }
});
