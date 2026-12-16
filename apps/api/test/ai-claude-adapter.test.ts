/**
 * What only the Claude adapter does: the request a feature's answer turns into (tools from their zod schemas, the JSON
 * schema as structured output, web search and fetch as server tools, effort, the cached instructions, the deadline,
 * server-side fallback), the order it drops features the API turns down, paused turns, attachments it can't read, how
 * it reports tokens, and which provider the settings pick. A stub stands in for the SDK; no network.
 */
import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod/v4";
import { createModel, tool, type ModelAdapter } from "../src/ai";
import { claudeSchema, createClaudeAdapter } from "../src/ai/anthropic";
import { chooseProvider } from "../src/ai/provider";
import { badRequest, claudeStub, message, textBlock, type ClaudeReply } from "./claude-stub";

const MODELS = { assistant: "claude-a", planner: "claude-p", inbox: "claude-i", lookup: "claude-l", seed: "claude-s", camera: "claude-c", guide: "claude-g", taste: "claude-t" };
const setUp = (replies: ClaudeReply[], record?: (model: string, u: { inputTokens: number; outputTokens: number; cachedTokens: number }) => Promise<void>) => {
  const stub = claudeStub(replies);
  const adapter: ModelAdapter = createClaudeAdapter(stub.claude, { models: MODELS, ...(record ? { record } : {}) });
  return { ...stub, model: createModel(adapter) };
};

describe("requests", () => {
  it("sends the tools with their zod schemas, effort, cached instructions, the deadline and server-side fallback", async () => {
    const { model, sent, options } = setUp([message([textBlock("Fine.")])]);
    const look = tool({ name: "look", description: "Look it up", input: z.object({ city: z.string().min(1) }), run: async () => "ok" });
    await model.answer({ purpose: "assistant", instructions: ["rules", "snapshot"], input: "Visa?", output: "text", tools: [look], ground: ["web"], effort: "minimal", limits: { outputTokens: 4000 }, deadline: Date.now() + 60_000 });
    const p = sent[0]! as Record<string, any>;
    expect(p.model).toBe("claude-a");
    expect(p.system).toEqual([{ type: "text", text: "rules\n\nsnapshot", cache_control: { type: "ephemeral" } }]);
    expect(p.tools[0]).toMatchObject({ name: "look", description: "Look it up", eager_input_streaming: true, input_schema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] } });
    expect(p.tools[1]).toEqual({ type: "web_search_20260318", name: "web_search", max_uses: 5 });
    expect(p.tool_choice).toEqual({ type: "auto" });
    // Claude has no "minimal": it asks for the lowest effort.
    expect(p.output_config).toEqual({ effort: "low" });
    // Adaptive thinking shares max_tokens with the answer.
    expect(p.max_tokens).toBe(12_000);
    expect(p.betas).toEqual(["server-side-fallback-2026-07-01"]);
    expect(p.fallbacks).toBe("default");
    expect(options[0]!.timeout).toBeGreaterThan(59_000);
    expect(options[0]!.timeout).toBeLessThanOrEqual(60_000);
  });

  it("asks for the answer's JSON schema as structured output, without the keywords it rejects", async () => {
    const { model, sent } = setUp([message([textBlock('{"nights": 3, "city": "Kyoto"}')])]);
    const out = z.object({ nights: z.number().int().min(1).max(30), city: z.string().max(40), note: z.string().optional() });
    const answer = await model.answer({ purpose: "planner", instructions: ["Plan."], input: "Go", output: out });
    expect(answer.value).toEqual({ nights: 3, city: "Kyoto" });
    const format = (sent[0] as Record<string, any>).output_config.format;
    expect(format.type).toBe("json_schema");
    expect(format.schema.additionalProperties).toBe(false);
    expect(JSON.stringify(format.schema)).not.toMatch(/maximum|minimum|maxLength/);
  });

  it("reads pages with web fetch, and leaves out map grounding, reported once per purpose", async () => {
    const { model, sent } = setUp([message([textBlock("ok")]), message([textBlock("ok")])]);
    const events: string[] = [];
    const ask = () => model.answer({ purpose: "lookup", instructions: ["x"], input: "y", output: "text", ground: ["web", "maps", "pages"], on: (e) => e.type === "degraded" && events.push(e.feature) });
    await ask();
    await ask();
    expect((sent[0] as Record<string, any>).tools.map((t: { name: string }) => t.name)).toEqual(["web_search", "web_fetch"]);
    expect(events).toEqual(["Google Maps grounding"]);
  });

  it("turns tools off on the last round", async () => {
    const { model, sent } = setUp([message([textBlock("Done.")])]);
    const look = tool({ name: "look", description: "", input: z.object({}), run: async () => "ok" });
    await model.answer({ purpose: "assistant", instructions: ["x"], input: "y", output: "text", tools: [look], limits: { rounds: 1 } });
    expect((sent[0] as Record<string, any>).tool_choice).toEqual({ type: "none" });
  });

  it("sends photos and PDFs as blocks and says which attachments it couldn't read", async () => {
    const { model, sent } = setUp([message([textBlock("A menu.")])]);
    const events: string[] = [];
    await model.answer({
      purpose: "camera",
      instructions: ["What is it?"],
      input: ["Look", { mediaType: "image/png", data: "aW1n" }, { mediaType: "application/pdf", data: "cGRm" }, { mediaType: "audio/webm", data: "dm9p" }],
      output: "text",
      on: (e) => e.type === "degraded" && events.push(e.feature),
    });
    const content = (sent[0] as Record<string, any>).messages[0].content;
    expect(content.map((b: { type: string }) => b.type)).toEqual(["text", "image", "document", "text"]);
    expect(content[3].text).toMatch(/audio\/webm/);
    expect(events).toEqual(["unreadable attachment"]);
  });
});

describe("tool rounds", () => {
  it("sends every result in one message, errors marked, and its own turn back unchanged", async () => {
    const turn = [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "tool_use", id: "a", name: "look", input: { city: "Kyoto" } },
      { type: "tool_use", id: "b", name: "look", input: { city: "" } },
    ];
    const { model, sent } = setUp([message(turn as never, "tool_use"), message([textBlock("Both done.")])]);
    const look = tool({ name: "look", description: "", input: z.object({ city: z.string().min(1) }), run: async ({ city }) => ({ city }) });
    await model.answer({ purpose: "assistant", instructions: ["x"], input: "y", output: "text", tools: [look] });
    const msgs = (sent[1] as Record<string, any>).messages;
    expect(msgs[1]).toEqual({ role: "assistant", content: turn });
    expect(msgs[2].role).toBe("user");
    expect(msgs[2].content[0]).toEqual({ type: "tool_result", tool_use_id: "a", content: '{"city":"Kyoto"}' });
    // The Model checks the arguments against the zod schema before running a tool.
    expect(msgs[2].content[1]).toMatchObject({ type: "tool_result", tool_use_id: "b", is_error: true });
  });

  it("never runs the calls of a turn cut off at max_tokens", async () => {
    const run = vi.fn(async () => "ok");
    const { model } = setUp([message([{ type: "tool_use", id: "a", name: "look", input: {} }] as never, "max_tokens")]);
    const look = tool({ name: "look", description: "", input: z.object({}), run });
    await expect(model.answer({ purpose: "assistant", instructions: ["x"], input: "y", output: "text", tools: [look] })).rejects.toMatchObject({ reason: "cut_off" });
    expect(run).not.toHaveBeenCalled();
  });

  it("carries on a paused server-tool turn, as one round", async () => {
    const { model, sent } = setUp([
      message([{ type: "server_tool_use", id: "s", name: "web_search", input: { query: "q" } }] as never, "pause_turn"),
      message([textBlock("Found it.")]),
    ]);
    const answer = await model.answer({ purpose: "lookup", instructions: ["x"], input: "y", output: "text", ground: ["web"] });
    expect(answer.text).toBe("Found it.");
    expect(answer.rounds).toBe(1);
    expect((sent[1] as Record<string, any>).messages.at(-1)).toMatchObject({ role: "assistant", content: [{ type: "server_tool_use", id: "s" }] });
  });
});

describe("what the API turns down", () => {
  it("drops server-side fallback, then structured output, then web fetch, then web search, and remembers each per purpose", async () => {
    const { model, sent } = setUp([badRequest(), badRequest(), message([textBlock('{"ok": true}')]), message([textBlock('{"ok": true}')])]);
    const ask = () => model.answer({ purpose: "seed", instructions: ["x"], input: "y", output: z.object({ ok: z.boolean() }), ground: ["pages"] });
    await ask();
    const last = sent[2] as Record<string, any>;
    expect(last.fallbacks).toBeUndefined();
    expect(last.output_config).toBeUndefined();
    // Without structured output the schema is in the instructions, and the Model still checks the answer.
    expect(last.system[0].text).toMatch(/JSON schema/);
    expect(last.tools.map((t: { name: string }) => t.name)).toEqual(["web_fetch"]);
    await ask();
    expect((sent[3] as Record<string, any>).output_config).toBeUndefined();
  });

  it("maps API errors to the Model's reasons", async () => {
    const cases: [Error, string][] = [
      [new Anthropic.RateLimitError(429, undefined, "slow down", new Headers()), "busy"],
      [new Anthropic.AuthenticationError(401, undefined, "who", new Headers()), "denied"],
      [new Anthropic.InternalServerError(500, undefined, "oops", new Headers()), "unavailable"],
    ];
    for (const [error, reason] of cases) {
      const { model } = setUp([error]);
      await expect(model.answer({ purpose: "inbox", instructions: ["x"], input: "y", output: "text" })).rejects.toMatchObject({ reason });
    }
  });

  it("tries a broken stream once more", async () => {
    const { model, sent } = setUp([new Error("socket hang up"), message([textBlock("ok")])]);
    expect((await model.answer({ purpose: "inbox", instructions: ["x"], input: "y", output: "text" })).text).toBe("ok");
    expect(sent).toHaveLength(2);
  });
});

describe("tokens", () => {
  it("records each request's tokens, cache reads included, for the AI budget", async () => {
    const record = vi.fn(async () => undefined);
    const { model } = setUp([message([textBlock("ok")], "end_turn", { input_tokens: 100, cache_read_input_tokens: 900, cache_creation_input_tokens: 50, output_tokens: 30 })], record);
    await model.answer({ purpose: "taste", instructions: ["x"], input: "y", output: "text" });
    expect(record).toHaveBeenCalledWith("claude-t", { inputTokens: 1050, outputTokens: 30, cachedTokens: 900 });
  });
});

describe("claudeSchema", () => {
  it("closes every object and drops what structured outputs reject", () => {
    expect(claudeSchema({ type: "object", properties: { a: { type: "array", minItems: 1, items: { type: "object", properties: {} } } } })).toEqual({
      type: "object",
      additionalProperties: false,
      properties: { a: { type: "array", items: { type: "object", properties: {}, additionalProperties: false } } },
    });
  });
});

describe("chooseProvider", () => {
  const none = { AI_PROVIDER: undefined, ANTHROPIC_API_KEY: undefined, VERTEX_PROJECT_ID: undefined, GOOGLE_CLOUD_PROJECT: undefined, VERTEX_REGION: "global", GEMINI_API_KEY: undefined };
  it("picks Gemini when it is set up, then Claude with a key, and follows AI_PROVIDER", () => {
    expect(chooseProvider(none)).toBeNull();
    expect(chooseProvider({ ...none, GEMINI_API_KEY: "g" })).toBe("gemini");
    expect(chooseProvider({ ...none, ANTHROPIC_API_KEY: "a" })).toBe("anthropic");
    expect(chooseProvider({ ...none, GEMINI_API_KEY: "g", ANTHROPIC_API_KEY: "a" })).toBe("gemini");
    expect(chooseProvider({ ...none, GEMINI_API_KEY: "g", AI_PROVIDER: "anthropic" })).toBe("anthropic");
    expect(chooseProvider({ ...none, AI_PROVIDER: "gemini" })).toBeNull();
  });
});
