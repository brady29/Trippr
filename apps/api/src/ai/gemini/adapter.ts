import { ApiError, FunctionCallingConfigMode, ThinkingLevel, type Content, type GenerateContentConfig, type Part, type Tool as GeminiTool } from "@google/genai";
import { RoundFailure, type ModelAdapter, type RoundReply, type RoundRequest, type ToolCall, type TranscriptEntry } from "../adapter";
import type { Attachment, Effort, Grounding, Logger, Place, Purpose, Source } from "../model";
import {
  BUILT_IN_WITH_FUNCTIONS,
  MAPS_GROUNDING,
  PAGES_GROUNDING,
  RESPONSE_SCHEMA,
  SCHEMA_WITH_TOOLS,
  SEARCH_GROUNDING,
  THINKING_LEVEL,
  blocked,
  createDowngrades,
  joinParts,
  textOf,
  type Downgrade,
  type Downgrades,
  type Gemini,
} from "./client";
import { groundingOf } from "./grounding";
import { ATTR, annotate } from "../../telemetry/trace";

export interface GeminiAdapterOptions {
  /** The Gemini model each feature uses. */
  models: Record<Purpose, string>;
  /** Each round (time, calls, tokens) at info; each feature Gemini turns down at warn. */
  log?: Logger;
}

/**
 * The optional request features each purpose drops, in this order, when Gemini turns a request down (a 400, or a
 * 403 for grounding that needs paid billing). Once dropped, a feature stays off for that purpose on this adapter.
 */
const DOWNGRADES: Record<Purpose, Downgrade[]> = {
  assistant: [BUILT_IN_WITH_FUNCTIONS, THINKING_LEVEL],
  planner: [MAPS_GROUNDING, BUILT_IN_WITH_FUNCTIONS, SCHEMA_WITH_TOOLS, THINKING_LEVEL],
  inbox: [RESPONSE_SCHEMA, THINKING_LEVEL],
  // The link lookup can drop Search and still read pages with URL context.
  lookup: [SCHEMA_WITH_TOOLS, MAPS_GROUNDING, SEARCH_GROUNDING],
  // A seed link is read with URL context when it can be; without it, only what was pasted or attached.
  seed: [PAGES_GROUNDING, SCHEMA_WITH_TOOLS, RESPONSE_SCHEMA, THINKING_LEVEL],
  camera: [SCHEMA_WITH_TOOLS, SEARCH_GROUNDING, RESPONSE_SCHEMA, THINKING_LEVEL],
  guide: [RESPONSE_SCHEMA, THINKING_LEVEL],
  taste: [THINKING_LEVEL],
};

/** How each purpose is named in the logs. */
const LABEL: Record<Purpose, string> = {
  assistant: "assistant",
  planner: "trip setup",
  inbox: "inbox reader",
  lookup: "link lookup",
  seed: "seed reader",
  camera: "camera",
  guide: "guide write-up",
  taste: "persona writer",
};

const THINKING: Record<Effort, ThinkingLevel> = {
  minimal: ThinkingLevel.MINIMAL,
  low: ThinkingLevel.LOW,
  medium: ThinkingLevel.MEDIUM,
  high: ThinkingLevel.HIGH,
};

const GROUNDING: Record<Grounding, GeminiTool> = { web: { googleSearch: {} }, maps: { googleMaps: {} }, pages: { urlContext: {} } };

/** JSON Schema keywords Gemini's schemas don't take; the Model checks them itself afterwards. */
const UNSUPPORTED = new Set(["$schema", "pattern", "minLength", "maxLength", "default"]);

/** A JSON schema as Gemini takes it: without the keywords it doesn't know, or the safe-integer bounds zod adds. */
export function geminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(geminiSchema);
  if (!schema || typeof schema !== "object") return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (UNSUPPORTED.has(key)) continue;
    if ((key === "minimum" || key === "maximum") && Math.abs(Number(value)) === Number.MAX_SAFE_INTEGER) continue;
    out[key] = key === "properties" || key === "$defs" ? Object.fromEntries(Object.entries(value as object).map(([k, v]) => [k, geminiSchema(v)])) : geminiSchema(value);
  }
  return out;
}

/** Gemini calls without an id (the Developer API often leaves it out) get one of these, never sent back. */
const NO_ID = "gemini-call:";
const realId = (id: string) => (id.startsWith(NO_ID) ? {} : { id });

const inputPart = (p: string | Attachment): Part => (typeof p === "string" ? { text: p } : { inlineData: { mimeType: p.mediaType, data: p.data } });

function contentsOf(transcript: TranscriptEntry[]): Content[] {
  return transcript.map((entry): Content => {
    if (entry.role === "member") return { role: "user", parts: entry.parts.map(inputPart) };
    if (entry.role === "model") {
      // The model's own parts go back exactly as they came: Gemini needs its thought signatures.
      if (Array.isArray(entry.carry)) return { role: "model", parts: entry.carry as Part[] };
      return {
        role: "model",
        parts: [...(entry.text ? [{ text: entry.text }] : []), ...entry.calls.map((c) => ({ functionCall: { ...realId(c.id), name: c.name, args: c.args as Record<string, unknown> } }))],
      };
    }
    return {
      role: "user",
      parts: entry.results.map((r) => ({
        functionResponse: { ...realId(r.id), name: r.name, response: r.error !== undefined ? { error: r.error } : { output: r.output } },
      })),
    };
  });
}

function configOf(r: RoundRequest, signal: AbortSignal): GenerateContentConfig {
  const tools: GeminiTool[] = [
    ...(r.tools.length ? [{ functionDeclarations: r.tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: geminiSchema(t.jsonSchema) })) }] : []),
    ...r.ground.map((g) => GROUNDING[g]),
  ];
  return {
    systemInstruction: r.instructions.join("\n\n"),
    ...(tools.length ? { tools } : {}),
    ...(r.tools.length
      ? { toolConfig: { functionCallingConfig: { mode: r.toolChoice === "none" ? FunctionCallingConfigMode.NONE : FunctionCallingConfigMode.AUTO } } }
      : {}),
    ...(r.outputJsonSchema ? { responseMimeType: "application/json", responseJsonSchema: geminiSchema(r.outputJsonSchema) } : {}),
    maxOutputTokens: r.outputTokens,
    ...(r.effort ? { thinkingConfig: { thinkingLevel: THINKING[r.effort] } } : {}),
    abortSignal: signal,
    // The SDK sends this to Vertex as the server deadline: the time the request has left, not the client's default
    // (a round that writes a long answer can wait minutes for its first token).
    ...(r.remainingMs !== null ? { httpOptions: { timeout: Math.max(1, Math.floor(r.remainingMs)) } } : {}),
  };
}

function failureOf(error: unknown, signal: AbortSignal): RoundFailure {
  const message = error instanceof Error ? error.message : String(error);
  if (signal.aborted) return new RoundFailure("aborted", { message, cause: error });
  // API errors (rate limits, overload, bad requests) are final. Anything else is a dropped connection.
  if (error instanceof ApiError) {
    const s = error.status;
    const reason = s === 429 || s === 503 ? "busy" : s === 401 || s === 403 ? "denied" : s === 408 || s === 504 ? "timeout" : "unavailable";
    return new RoundFailure(reason, { message, cause: error });
  }
  return new RoundFailure("unavailable", { message, retryable: true, cause: error });
}

/** Gemini on Vertex AI (or the Gemini Developer API in local development), one streamed request per round. */
export function createGeminiAdapter(gemini: Gemini, options: GeminiAdapterOptions): ModelAdapter {
  const downgrades = new Map<Purpose, Downgrades>();
  const downgradesFor = (purpose: Purpose) => {
    let d = downgrades.get(purpose);
    if (!d) downgrades.set(purpose, (d = createDowngrades(DOWNGRADES[purpose])));
    return d;
  };

  return {
    async round(r, signal, onText): Promise<RoundReply> {
      const model = options.models[r.purpose];
      const label = LABEL[r.purpose];
      annotate({ [ATTR.provider]: "gcp.gemini", [ATTR.requestModel]: model }, `chat ${model}`);
      const degraded: string[] = [];
      const started = Date.now();
      try {
        const stream = await downgradesFor(r.purpose).send(
          configOf(r, signal),
          (config) => gemini.client.models.generateContentStream({ model, contents: contentsOf(r.transcript), config }),
          (feature, err) => {
            degraded.push(feature);
            options.log?.warn({ err, feature, purpose: r.purpose }, `${label}: Gemini turned down a feature; going on without it`);
          },
        );
        const parts: Part[] = [];
        const sources: Source[] = [];
        const places: Place[] = [];
        let searched = false;
        let finishReason: string | undefined;
        let refused = false;
        let usage: RoundReply["usage"] = null;
        let thoughtTokens: number | null = null;
        for await (const chunk of stream) {
          if (chunk.promptFeedback?.blockReason) refused = true;
          const candidate = chunk.candidates?.[0];
          for (const part of candidate?.content?.parts ?? []) {
            parts.push(part);
            if (part.text && !part.thought) onText(part.text);
          }
          const found = groundingOf(candidate);
          sources.push(...found.sources);
          places.push(...found.places);
          searched ||= found.searched;
          if (candidate?.finishReason) finishReason = candidate.finishReason;
          const u = chunk.usageMetadata;
          if (u) {
            thoughtTokens = u.thoughtsTokenCount ?? null;
            usage = { inputTokens: u.promptTokenCount ?? null, thoughtTokens, outputTokens: u.candidatesTokenCount ?? null };
          }
        }
        const joined = joinParts(parts);
        const calls: ToolCall[] = joined.flatMap((p, i) => (p.functionCall ? [{ id: p.functionCall.id ?? `${NO_ID}${i}`, name: p.functionCall.name ?? "", args: p.functionCall.args ?? {} }] : []));
        options.log?.info(
          {
            purpose: r.purpose,
            model,
            ms: Date.now() - started,
            functionCalls: calls.map((c) => c.name),
            finishReason: finishReason ?? null,
            promptTokens: usage?.inputTokens ?? null,
            thoughtTokens,
            outputTokens: usage?.outputTokens ?? null,
            mapsPlaces: places.length,
            sources: sources.length,
          },
          `${label}: Gemini round`,
        );
        return {
          text: textOf(joined),
          calls,
          carry: joined,
          finish: refused ? "refused" : (blocked(finishReason) ?? "done"),
          sources,
          places,
          searched,
          degraded,
          usage,
        };
      } catch (error) {
        throw failureOf(error, signal);
      }
    },
  };
}
