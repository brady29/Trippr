/**
 * Tracing: the spans an AI answer, a request and a query make, and what they never carry. An in-memory exporter
 * stands in for the OTLP one; no network.
 */
import { InMemorySpanExporter, SimpleSpanProcessor, type ReadableSpan } from "@opentelemetry/sdk-trace";
import Fastify from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod/v4";
import { createModel, tool } from "../src/ai";
import { createScriptedAdapter } from "../src/ai/scripted";
import type { AdminGraphClient } from "../src/db/graph";
import { startTelemetry, type Telemetry } from "../src/telemetry";
import { operationOf, traceQueries } from "../src/telemetry/db";
import { traceRequests } from "../src/telemetry/http";
import { addCost, inSpan } from "../src/telemetry/trace";

const exporter = new InMemorySpanExporter();
let telemetry: Telemetry;
beforeAll(() => {
  telemetry = startTelemetry({ exporter, processor: (e) => new SimpleSpanProcessor({ exporter: e }) });
});
afterAll(() => telemetry.close());
beforeEach(() => exporter.reset());

const spans = () => exporter.getFinishedSpans();
const named = (prefix: string) => spans().filter((s) => s.name.startsWith(prefix));
const parentOf = (s: ReadableSpan) => s.parentSpanContext?.spanId;

describe("an AI answer", () => {
  it("is one invoke_agent span with a chat span per round and an execute_tool span per call", async () => {
    const adapter = createScriptedAdapter();
    adapter.script("assistant", [
      { calls: [{ id: "a", name: "look", args: { city: "Kyoto" } }], usage: { inputTokens: 120, outputTokens: 8, thoughtTokens: null } },
      { text: "Kyoto it is.", usage: { inputTokens: 150, outputTokens: 12, thoughtTokens: null } },
    ]);
    const look = tool({ name: "look", description: "", input: z.object({ city: z.string() }), run: async ({ city }) => ({ city }) });
    await createModel(adapter).answer({ purpose: "assistant", instructions: ["x"], input: "y", output: "text", tools: [look] });

    const [agent] = named("invoke_agent");
    expect(agent!.name).toBe("invoke_agent assistant");
    expect(agent!.attributes).toMatchObject({ "gen_ai.operation.name": "invoke_agent", "gen_ai.agent.name": "assistant", "gadaboo.ai.rounds": 2, "gadaboo.ai.tool_calls": 1 });
    const chats = named("chat");
    expect(chats).toHaveLength(2);
    expect(chats.map((c) => parentOf(c))).toEqual([agent!.spanContext().spanId, agent!.spanContext().spanId]);
    expect(chats[0]!.attributes).toMatchObject({ "gen_ai.usage.input_tokens": 120, "gen_ai.usage.output_tokens": 8, "gen_ai.response.finish_reasons": ["done"], "gadaboo.ai.round": 0 });
    const [toolSpan] = named("execute_tool");
    expect(toolSpan!.name).toBe("execute_tool look");
    expect(toolSpan!.attributes).toMatchObject({ "gen_ai.tool.name": "look", "gen_ai.tool.call.id": "a" });
    expect(parentOf(toolSpan!)).toBe(agent!.spanContext().spanId);
    // Prompts and answers never go on a span.
    expect(JSON.stringify(spans().map((s) => s.attributes))).not.toMatch(/Kyoto it is|"y"/);
  });

  it("records why an answer failed", async () => {
    const adapter = createScriptedAdapter();
    adapter.script("inbox", [{ fail: "busy" }]);
    await expect(createModel(adapter).answer({ purpose: "inbox", instructions: ["x"], input: "y", output: "text" })).rejects.toMatchObject({ reason: "busy" });
    expect(named("invoke_agent")[0]!.attributes["error.type"]).toBe("busy");
    expect(named("invoke_agent")[0]!.status.code).toBe(2);
    expect(named("chat")[0]!.attributes["error.type"]).toBe("busy");
  });

  it("marks a tool that failed", async () => {
    const adapter = createScriptedAdapter();
    adapter.script("planner", [{ call: { name: "boom" } }, { text: "ok" }]);
    const boom = tool({ name: "boom", description: "", input: z.object({}), run: async () => Promise.reject(new Error("down")) });
    await createModel(adapter).answer({ purpose: "planner", instructions: ["x"], input: "y", output: "text", tools: [boom] });
    expect(named("execute_tool")[0]!.attributes["error.type"]).toBe("tool_failed");
  });

  it("adds up each call's cost on the round's span", async () => {
    await inSpan("chat", {}, async () => {
      addCost(0.001);
      addCost(0.0025);
    });
    expect(named("chat")[0]!.attributes["gadaboo.ai.cost_usd"]).toBe(0.0035);
  });
});

describe("a request", () => {
  const app = Fastify();
  traceRequests(app);
  app.get("/invites/:token", async () => ({ ok: true }));
  app.get("/fail", async () => {
    throw new Error("nope");
  });
  beforeAll(() => app.ready());
  afterAll(() => app.close());

  it("is a server span named by its route, never its path, and says its trace id", async () => {
    const res = await app.inject({ method: "GET", url: "/invites/secret-token?key=hush" });
    const [span] = named("GET");
    expect(span!.name).toBe("GET /invites/:token");
    expect(span!.attributes).toMatchObject({ "http.route": "/invites/:token", "http.response.status_code": 200 });
    expect(JSON.stringify([span!.name, span!.attributes])).not.toMatch(/secret-token|hush/);
    expect(res.headers["x-trace-id"]).toBe(span!.spanContext().traceId);
  });

  it("continues the caller's trace", async () => {
    const traceId = "4bf92f3577b34da6a3ce929d0e0e4736";
    await app.inject({ method: "GET", url: "/invites/x", headers: { traceparent: `00-${traceId}-00f067aa0ba902b7-01` } });
    const [span] = named("GET");
    expect(span!.spanContext().traceId).toBe(traceId);
    expect(parentOf(span!)).toBe("00f067aa0ba902b7");
  });

  it("is marked failed on a 500", async () => {
    await app.inject({ method: "GET", url: "/fail" });
    const [span] = named("GET /fail");
    expect(span!.status.code).toBe(2);
    expect(span!.attributes["http.response.status_code"]).toBe(500);
  });
});

describe("a query", () => {
  const fake = {
    dialect: "falkordb",
    query: async () => [{ n: 1 }, { n: 2 }],
    ping: async () => true,
    close: async () => undefined,
    applySchemaStatement: async () => undefined,
    dropAll: async () => undefined,
  } as AdminGraphClient;

  it("is a client span with the operation and the Cypher, never the parameters", async () => {
    const db = traceQueries(fake);
    expect(await db.ping()).toBe(true);
    const rows = await db.query("// who\nMATCH (t:Trip {id: $id}) RETURN t", { id: "private-trip" });
    expect(rows).toHaveLength(2);
    const [span] = named("MATCH");
    expect(span!.name).toBe("MATCH falkordb");
    expect(span!.attributes).toMatchObject({ "db.system.name": "falkordb", "db.operation.name": "MATCH", "db.response.returned_rows": 2 });
    expect(JSON.stringify(span!.attributes)).not.toMatch(/private-trip/);
  });

  it("names the operation from the first clause", () => {
    expect(operationOf("\n  // comment\n  merge (a)")).toBe("MERGE");
    expect(operationOf("")).toBe("QUERY");
  });
});
