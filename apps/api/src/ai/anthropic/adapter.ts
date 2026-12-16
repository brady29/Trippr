import Anthropic from "@anthropic-ai/sdk";
import type {
  BetaContentBlock,
  BetaContentBlockParam,
  BetaMessage,
  BetaMessageParam,
  BetaToolUnion,
  MessageCreateParamsBase,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { RoundFailure, type ModelAdapter, type RoundReply, type RoundRequest, type ToolCall, type TranscriptEntry } from "../adapter";
import type { Attachment, Effort, Finish, Logger, Purpose, Source } from "../model";
import { ATTR, annotate } from "../../telemetry/trace";

/** The one call the adapter makes. The SDK's client in production; a stub in tests. */
export interface ClaudeStream {
  on(event: "text", listener: (delta: string) => void): unknown;
  finalMessage(): Promise<BetaMessage>;
}
export interface Claude {
  stream(params: MessageCreateParamsBase, options: { signal: AbortSignal; timeout?: number }): ClaudeStream;
}

/** The SDK's client, as the adapter uses it. Credentials come from ANTHROPIC_API_KEY (or an `ant auth login` profile). */
export function createClaude(apiKey?: string): Claude {
  const client = new Anthropic(apiKey ? { apiKey } : {});
  return { stream: (params, options) => client.beta.messages.stream(params, options) };
}

export interface ClaudeAdapterOptions {
  /** The Claude model each feature uses. */
  models: Record<Purpose, string>;
  /** Every request's tokens, for the AI budget (the same shape the Gemini meter records). */
  record?: (model: string, usage: { inputTokens: number; outputTokens: number; cachedTokens: number }) => Promise<void>;
  /** Each round (time, calls, tokens) at info; each feature Claude turns down at warn. */
  log?: Logger;
}

/**
 * Optional request features, dropped in this order when the API turns a request down with a 400. Once dropped, a
 * feature stays off for that purpose on this adapter, as with Gemini.
 */
const FEATURES = ["server-side fallback", "JSON schema", "web fetch", "web search"] as const;
type Feature = (typeof FEATURES)[number];

/** What Gemini calls map grounding has no Claude equivalent: it is reported once per purpose and left out. */
export const MAPS_UNSUPPORTED = "Google Maps grounding";

/** Claude's effort levels: there is no "minimal", so it asks for the lowest. */
const EFFORT: Record<Effort, "low" | "medium" | "high"> = { minimal: "low", low: "low", medium: "medium", high: "high" };

/** A paused server-tool turn (a long web search) is sent back to carry on, at most this many times per round. */
const MAX_CONTINUATIONS = 3;

/** Adaptive thinking shares max_tokens with the answer, so the answer's budget gets this much room on top. */
const THINKING_ROOM = 8_000;

/** JSON Schema keywords structured outputs don't take; the Model checks them itself afterwards. */
const UNSUPPORTED = new Set(["$schema", "pattern", "minLength", "maxLength", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minItems", "maxItems", "default", "format"]);

/** A JSON schema as structured outputs take it: no keywords it rejects, and every object closed. */
export function claudeSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(claudeSchema);
  if (!schema || typeof schema !== "object") return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (UNSUPPORTED.has(key)) continue;
    out[key] = key === "properties" || key === "$defs" ? Object.fromEntries(Object.entries(value as object).map(([k, v]) => [k, claudeSchema(v)])) : claudeSchema(value);
  }
  if (out.type === "object" && out.additionalProperties === undefined) out.additionalProperties = false;
  return out;
}

const attachmentBlock = (a: Attachment): BetaContentBlockParam | null => {
  if (a.mediaType === "application/pdf") return { type: "document", source: { type: "base64", media_type: "application/pdf", data: a.data } };
  if (a.mediaType === "image/jpeg" || a.mediaType === "image/png" || a.mediaType === "image/webp" || a.mediaType === "image/gif") {
    return { type: "image", source: { type: "base64", media_type: a.mediaType, data: a.data } };
  }
  return null; // Voice clips and HEIC photos: Claude can't take them (see `unreadable`).
};

/** The transcript as Claude's messages, and whether any attachment had to be left out. */
function messagesOf(transcript: TranscriptEntry[]): { messages: BetaMessageParam[]; leftOut: boolean } {
  let leftOut = false;
  const messages = transcript.map((entry): BetaMessageParam => {
    if (entry.role === "member") {
      const content: BetaContentBlockParam[] = [];
      for (const part of entry.parts) {
        if (typeof part === "string") {
          if (part) content.push({ type: "text", text: part });
          continue;
        }
        const block = attachmentBlock(part);
        if (block) content.push(block);
        else {
          leftOut = true;
          content.push({ type: "text", text: `(A ${part.mediaType} file was attached here, which this model can't read.)` });
        }
      }
      return { role: "user", content: content.length ? content : [{ type: "text", text: "(empty)" }] };
    }
    if (entry.role === "model") {
      // The model's own blocks go back exactly as they came: thinking blocks must not change.
      if (Array.isArray(entry.carry)) return { role: "assistant", content: entry.carry as BetaContentBlockParam[] };
      const content: BetaContentBlockParam[] = [
        ...(entry.text ? [{ type: "text" as const, text: entry.text }] : []),
        ...entry.calls.map((c) => ({ type: "tool_use" as const, id: c.id, name: c.name, input: (c.args ?? {}) as Record<string, unknown> })),
      ];
      return { role: "assistant", content: content.length ? content : [{ type: "text", text: "" }] };
    }
    // Every result in one message, so the model keeps calling tools in parallel.
    return {
      role: "user",
      content: entry.results.map((r) => ({
        type: "tool_result" as const,
        tool_use_id: r.id,
        ...(r.error !== undefined ? { is_error: true, content: r.error } : { content: JSON.stringify(r.output ?? null) }),
      })),
    };
  });
  return { messages, leftOut };
}

const siteOf = (url: string) => {
  try {
    return `https://${new URL(url).hostname.replace(/^www\./, "")}/`;
  } catch {
    return null;
  }
};

/** What the server tools showed: search results, pages fetched, and the parts of the answer each one backs. */
function groundingOf(content: BetaContentBlock[]): { sources: Source[]; searched: boolean } {
  const byUrl = new Map<string, Source>();
  let searched = false;
  const add = (source: Source) => {
    const seen = byUrl.get(source.url);
    if (!seen) byUrl.set(source.url, source);
    else if (!seen.citedText && source.citedText) seen.citedText = source.citedText;
  };
  for (const block of content) {
    if (block.type === "server_tool_use" && block.name === "web_search") searched = true;
    if (block.type === "web_search_tool_result" && Array.isArray(block.content)) {
      for (const r of block.content) add({ kind: "web", url: r.url, direct: true, title: r.title || null, site: siteOf(r.url), citedText: null });
    }
    if (block.type === "web_fetch_tool_result" && block.content.type === "web_fetch_result") {
      add({ kind: "page", url: block.content.url, direct: true, title: null, site: null, citedText: null });
    }
    if (block.type === "text") {
      for (const c of block.citations ?? []) {
        if (c.type === "web_search_result_location") add({ kind: "web", url: c.url, direct: true, title: c.title, site: siteOf(c.url), citedText: c.cited_text || null });
      }
    }
  }
  return { sources: [...byUrl.values()], searched };
}

function finishOf(message: BetaMessage): Finish {
  switch (message.stop_reason) {
    case "refusal":
      return "refused";
    case "max_tokens":
    case "model_context_window_exceeded":
      return "cut_off";
    default:
      // A tool call whose input isn't an object can't be run.
      return message.content.some((b) => b.type === "tool_use" && (typeof b.input !== "object" || b.input === null || Array.isArray(b.input))) ? "malformed" : "done";
  }
}

function failureOf(error: unknown, signal: AbortSignal): RoundFailure {
  const message = error instanceof Error ? error.message : String(error);
  if (signal.aborted || error instanceof Anthropic.APIUserAbortError) return new RoundFailure("aborted", { message, cause: error });
  if (error instanceof Anthropic.APIConnectionTimeoutError) return new RoundFailure("timeout", { message, cause: error });
  if (error instanceof Anthropic.APIConnectionError) return new RoundFailure("unavailable", { message, retryable: true, cause: error });
  if (error instanceof Anthropic.APIError) {
    const s = error.status;
    const reason = s === 429 || s === 529 || s === 503 ? "busy" : s === 401 || s === 403 ? "denied" : s === 408 || s === 504 ? "timeout" : "unavailable";
    return new RoundFailure(reason, { message, cause: error });
  }
  // The stream broke off, or a tool call's input couldn't be read as it streamed: worth one more try.
  return new RoundFailure("unavailable", { message, retryable: true, cause: error });
}

/**
 * Claude on the Anthropic API, one streamed request per round (plus continuations of a paused server-tool turn).
 * Plays the same part as the Gemini adapter: tools from their zod schemas, the answer as JSON through structured
 * outputs, web search and page reading as server tools, effort, the deadline, and the round's sources.
 */
export function createClaudeAdapter(claude: Claude, options: ClaudeAdapterOptions): ModelAdapter {
  const off = new Map<Purpose, Set<Feature>>();
  const mapsReported = new Set<Purpose>();
  const offFor = (purpose: Purpose) => {
    let set = off.get(purpose);
    if (!set) off.set(purpose, (set = new Set()));
    return set;
  };

  function paramsOf(r: RoundRequest, model: string, messages: BetaMessageParam[], dropped: Set<Feature>): MessageCreateParamsBase {
    const tools: BetaToolUnion[] = [
      ...r.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.jsonSchema as { type: "object" }, eager_input_streaming: true })),
      ...(r.ground.includes("web") && !dropped.has("web search") ? [{ type: "web_search_20260318" as const, name: "web_search" as const, max_uses: 5 }] : []),
      ...(r.ground.includes("pages") && !dropped.has("web fetch") ? [{ type: "web_fetch_20260318" as const, name: "web_fetch" as const, max_uses: 5 }] : []),
    ];
    const format = r.outputJsonSchema && !dropped.has("JSON schema") ? { type: "json_schema" as const, schema: claudeSchema(r.outputJsonSchema) as Record<string, unknown> } : null;
    // Without structured outputs the schema goes in the instructions instead; the Model checks the answer either way.
    const schemaNote = r.outputJsonSchema && !format ? [`Answer with JSON only (no prose, no code fence) matching this JSON schema:\n${JSON.stringify(r.outputJsonSchema)}`] : [];
    return {
      model,
      max_tokens: r.outputTokens + THINKING_ROOM,
      // The instructions never change within a feature, so they are cached.
      system: [{ type: "text", text: [...r.instructions, ...schemaNote].join("\n\n"), cache_control: { type: "ephemeral" } }],
      messages,
      ...(tools.length ? { tools } : {}),
      ...(tools.length ? { tool_choice: r.toolChoice === "none" ? { type: "none" as const } : { type: "auto" as const } } : {}),
      ...(format || r.effort ? { output_config: { ...(format ? { format } : {}), ...(r.effort ? { effort: EFFORT[r.effort] } : {}) } } : {}),
      // A declined request is re-run on the model's default fallback inside the same call.
      ...(dropped.has("server-side fallback") ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }),
    };
  }

  /** One request, turned-down features dropped one at a time. */
  async function send(r: RoundRequest, model: string, messages: BetaMessageParam[], signal: AbortSignal, onText: (t: string) => void, degraded: string[]): Promise<BetaMessage> {
    const dropped = offFor(r.purpose);
    for (;;) {
      const timeout = r.remainingMs !== null ? Math.max(1, Math.floor(r.remainingMs)) : undefined;
      try {
        const stream = claude.stream(paramsOf(r, model, messages, dropped), { signal, ...(timeout ? { timeout } : {}) });
        stream.on("text", onText);
        return await stream.finalMessage();
      } catch (error) {
        const next = error instanceof Anthropic.BadRequestError ? FEATURES.find((f) => !dropped.has(f) && usesFeature(r, f)) : undefined;
        if (!next) throw error;
        dropped.add(next);
        degraded.push(next);
        options.log?.warn({ err: error, feature: next, purpose: r.purpose }, `${r.purpose}: Claude turned down a feature; going on without it`);
      }
    }
  }

  return {
    async round(r, signal, onText): Promise<RoundReply> {
      const model = options.models[r.purpose];
      annotate({ [ATTR.provider]: "anthropic", [ATTR.requestModel]: model }, `chat ${model}`);
      const degraded: string[] = [];
      if (r.ground.includes("maps") && !mapsReported.has(r.purpose)) {
        mapsReported.add(r.purpose);
        degraded.push(MAPS_UNSUPPORTED);
      }
      const started = Date.now();
      try {
        const { messages, leftOut } = messagesOf(r.transcript);
        if (leftOut) degraded.push("unreadable attachment");
        const blocks: BetaContentBlock[] = [];
        let message: BetaMessage;
        let input = 0;
        let output = 0;
        let cached = 0;
        for (let turn = 0; ; turn++) {
          message = await send(r, model, blocks.length ? [...messages, { role: "assistant", content: blocks as BetaContentBlockParam[] }] : messages, signal, onText, degraded);
          blocks.push(...message.content);
          const u = message.usage;
          cached += (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
          input += u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
          output += u.output_tokens;
          await options.record?.(model, { inputTokens: u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), outputTokens: u.output_tokens, cachedTokens: (u.cache_read_input_tokens ?? 0) });
          if (message.stop_reason !== "pause_turn" || turn >= MAX_CONTINUATIONS) break;
        }
        const calls: ToolCall[] = blocks.flatMap((b) => (b.type === "tool_use" ? [{ id: b.id, name: b.name, args: b.input }] : []));
        const text = blocks.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
        const { sources, searched } = groundingOf(blocks);
        const finish = finishOf({ ...message, content: blocks });
        options.log?.info(
          { purpose: r.purpose, model, ms: Date.now() - started, functionCalls: calls.map((c) => c.name), stopReason: message.stop_reason, inputTokens: input, cachedTokens: cached, outputTokens: output, sources: sources.length },
          `${r.purpose}: Claude round`,
        );
        return { text, calls, carry: blocks, finish, sources, places: [], searched, degraded, usage: { inputTokens: input, thoughtTokens: null, outputTokens: output } };
      } catch (error) {
        throw failureOf(error, signal);
      }
    },
  };
}

function usesFeature(r: RoundRequest, feature: Feature): boolean {
  switch (feature) {
    case "server-side fallback":
      return true;
    case "JSON schema":
      return r.outputJsonSchema !== null;
    case "web fetch":
      return r.ground.includes("pages");
    case "web search":
      return r.ground.includes("web");
  }
}
