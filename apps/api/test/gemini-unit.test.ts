/**
 * The Gemini client's own helpers with a stub in place of the SDK's client: setup, reading responses, and coping
 * when Gemini turns an option down. Each feature's requests are in ai-gemini-adapter.test.ts and
 * ai-adapter-contract.test.ts.
 */
import { ApiError } from "@google/genai";
import { describe, expect, it } from "vitest";
import { parseJsonText } from "../src/ai/json";
import {
  BUILT_IN_WITH_FUNCTIONS,
  MAPS_GROUNDING,
  SEARCH_GROUNDING,
  SCHEMA_WITH_TOOLS,
  blocked,
  createDowngrades,
  createGemini,
  joinParts,
  textOf,
} from "../src/ai/gemini/client";
import { cloudSeverity } from "../src/log-severity";
import { badRequest, billing } from "./gemini-stub";

describe("Gemini setup", () => {
  const base = { VERTEX_REGION: "global", GEMINI_API_KEY: undefined, VERTEX_PROJECT_ID: undefined, GOOGLE_CLOUD_PROJECT: undefined };

  it("uses Vertex AI when a project is set, the Developer API with a key, and nothing otherwise", () => {
    expect(createGemini({ ...base, VERTEX_PROJECT_ID: "gadaboo-prod" })?.backend).toBe("vertex");
    expect(createGemini({ ...base, GOOGLE_CLOUD_PROJECT: "gadaboo-prod", GEMINI_API_KEY: "k" })?.backend).toBe("vertex");
    expect(createGemini({ ...base, GEMINI_API_KEY: "k" })?.backend).toBe("developer");
    expect(createGemini(base)).toBeNull();
    expect(createGemini({ ...base, VERTEX_PROJECT_ID: "" })).toBeNull();
  });
});

describe("reading responses", () => {
  it("takes the answer's text without thoughts, and JSON with or without a fence", () => {
    expect(textOf([{ text: "thinking", thought: true }, { text: '{"a":' }, { text: "1}" }])).toBe('{"a":1}');
    expect(parseJsonText('```json\n{"a": 1}\n```')).toEqual({ a: 1 });
    expect(parseJsonText('Here it is: {"a": {"b": 2}} Enjoy.')).toEqual({ a: { b: 2 } });
    expect(() => parseJsonText("no json here")).toThrow();
  });

  it("joins streamed text but keeps signed parts and calls as they came", () => {
    const parts = joinParts([
      { text: "Hel" },
      { text: "lo" },
      { text: "", thoughtSignature: "sig" },
      { functionCall: { name: "get_route", args: {} }, thoughtSignature: "sig2" },
      { text: " there" },
    ]);
    expect(parts).toEqual([{ text: "Hello" }, { text: "", thoughtSignature: "sig" }, { functionCall: { name: "get_route", args: {} }, thoughtSignature: "sig2" }, { text: " there" }]);
  });

  it("sorts finish reasons into refused, cut off and malformed", () => {
    expect(blocked("STOP")).toBeNull();
    expect(blocked(undefined)).toBeNull();
    expect(blocked("SAFETY")).toBe("refused");
    expect(blocked("MAX_TOKENS")).toBe("cut_off");
    expect(blocked("MALFORMED_FUNCTION_CALL")).toBe("malformed");
  });
});

describe("downgrades", () => {
  it("drops one optional feature at a time on a 400, and remembers it", async () => {
    const d = createDowngrades([MAPS_GROUNDING, BUILT_IN_WITH_FUNCTIONS, SCHEMA_WITH_TOOLS]);
    const config = { tools: [{ functionDeclarations: [{ name: "f" }] }, { googleMaps: {} }, { googleSearch: {} }], responseJsonSchema: {}, responseMimeType: "application/json" };
    const seen: unknown[] = [];
    let failures = 2;
    const send = async (c: unknown) => {
      seen.push(c);
      if (failures-- > 0) throw badRequest();
      return "ok";
    };
    const dropped: string[] = [];
    expect(await d.send(config, send, (f) => dropped.push(f))).toBe("ok");
    expect(dropped).toEqual(["Google Maps grounding", "built-in tools with functions"]);
    const without = { tools: [{ functionDeclarations: [{ name: "f" }] }], responseJsonSchema: {}, responseMimeType: "application/json" };
    expect(seen.at(-1)).toEqual(without);

    // The next request starts without them, and has nothing new to drop.
    const again: string[] = [];
    seen.length = 0;
    expect(await d.send(config, send, (f) => again.push(f))).toBe("ok");
    expect(seen).toEqual([without]);
    expect(again).toEqual([]);
  });

  it("passes other errors through, and a 400 when nothing is left to drop", async () => {
    const d = createDowngrades([MAPS_GROUNDING]);
    const dropped: string[] = [];
    await expect(d.send({}, async () => Promise.reject(new ApiError({ message: "busy", status: 429 })), (f) => dropped.push(f))).rejects.toThrow("busy");
    await expect(d.send({ tools: [{ googleSearch: {} }] }, async () => Promise.reject(badRequest()), (f) => dropped.push(f))).rejects.toThrow("Invalid argument");
    expect(dropped).toEqual([]);
  });

  it("drops grounding, and only grounding, when it needs a paid billing account (403)", async () => {
    const d = createDowngrades([SCHEMA_WITH_TOOLS, MAPS_GROUNDING, SEARCH_GROUNDING]);
    const config = { tools: [{ googleSearch: {} }, { googleMaps: {} }, { urlContext: {} }], responseJsonSchema: {}, responseMimeType: "application/json" };
    const seen: { tools?: unknown[] }[] = [];
    const send = async (c: { tools?: unknown[] }) => {
      seen.push(c);
      if ((c.tools ?? []).some((t) => "googleMaps" in (t as object) || "googleSearch" in (t as object))) throw billing();
      return "ok";
    };
    const dropped: string[] = [];
    expect(await d.send(config, send, (f) => dropped.push(f))).toBe("ok");
    // the schema isn't what was refused, so it stays; URL context reads the page itself and stays too
    expect(dropped).toEqual(["Google Maps grounding", "Google Search grounding"]);
    expect(seen.at(-1)).toEqual({ tools: [{ urlContext: {} }], responseJsonSchema: {}, responseMimeType: "application/json" });

    // a 403 with no grounding left means the project can't call Gemini at all: passed on
    const plain = createDowngrades([MAPS_GROUNDING, SCHEMA_WITH_TOOLS]);
    const none: string[] = [];
    await expect(
      plain.send({ tools: [{ functionDeclarations: [] }], responseJsonSchema: {} }, async () => Promise.reject(billing()), (f) => none.push(f)),
    ).rejects.toThrow("paid billing");
    expect(none).toEqual([]);
  });
});

describe("log levels", () => {
  it("gives every log line a severity Cloud Logging understands", () => {
    expect(cloudSeverity("warn", 40)).toEqual({ level: 40, severity: "WARNING" });
    expect(cloudSeverity("info", 30)).toEqual({ level: 30, severity: "INFO" });
    expect(cloudSeverity("error", 50)).toEqual({ level: 50, severity: "ERROR" });
  });
});
