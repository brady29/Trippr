import { ApiError, GoogleGenAI, type Content, type GenerateContentConfig, type Part, type Tool } from "@google/genai";
import type { Config } from "../../config";

/**
 * Gemini, the model behind every AI feature: trip setup, the trip assistant, and the inbox reader and link lookup.
 *
 * On Google Cloud it runs on Vertex AI with the service account's Application Default Credentials (no key): set
 * VERTEX_PROJECT_ID (or GOOGLE_CLOUD_PROJECT) and give the service account the Vertex AI User role. For local
 * development without Google Cloud, GEMINI_API_KEY uses the Gemini Developer API instead.
 */
export interface Gemini {
  client: GoogleGenAI;
  backend: "vertex" | "developer";
}

type GeminiConfig = Pick<Config, "VERTEX_PROJECT_ID" | "GOOGLE_CLOUD_PROJECT" | "VERTEX_REGION" | "GEMINI_API_KEY">;

export const geminiProject = (config: Pick<Config, "VERTEX_PROJECT_ID" | "GOOGLE_CLOUD_PROJECT">) =>
  config.VERTEX_PROJECT_ID || config.GOOGLE_CLOUD_PROJECT || null;

/** Whether Gemini is set up on this server (a project or a key). */
export const geminiConfigured = (config: GeminiConfig) => Boolean(geminiProject(config) || config.GEMINI_API_KEY);

/** A client, or null when Gemini isn't set up. `timeoutMs` bounds each request. */
export function createGemini(config: GeminiConfig, options: { timeoutMs?: number } = {}): Gemini | null {
  const httpOptions = { timeout: options.timeoutMs ?? 120_000 };
  const project = geminiProject(config);
  if (project) return { backend: "vertex", client: new GoogleGenAI({ enterprise: true, project, location: config.VERTEX_REGION, httpOptions }) };
  if (config.GEMINI_API_KEY) return { backend: "developer", client: new GoogleGenAI({ apiKey: config.GEMINI_API_KEY, httpOptions }) };
  return null;
}

// --- request options some models turn down -------------------------------------

const isBuiltIn = (t: Tool) => Boolean(t.googleSearch || t.googleMaps || t.urlContext);
const toolList = (config: GenerateContentConfig) => (Array.isArray(config.tools) ? (config.tools as Tool[]) : []);

/**
 * A request option that not every Gemini model or backend accepts. When a request comes back 400 (invalid
 * argument), the first optional feature it uses is dropped and the request is sent again; that feature then stays
 * off for this process, so later requests don't pay for the failure. Everything still works without them: they
 * add grounding or tighten the output, and the code checks the output either way.
 *
 * Google Search and Maps grounding can also come back 403: they need a paid billing account in a supported region
 * (free-trial credit isn't enough), while a plain request on the same project works. So a 403 drops grounding
 * features only; once none is left the 403 is passed on, since it then means the project itself can't call Gemini.
 */
export interface Downgrade {
  name: string;
  applies(config: GenerateContentConfig): boolean;
  strip(config: GenerateContentConfig): GenerateContentConfig;
  /** Google Search or Maps grounding, which a 403 for billing or region can also turn off. */
  grounding?: boolean;
}

/** Google Search, Maps or URL context next to Gadaboo's own functions in one request. */
export const BUILT_IN_WITH_FUNCTIONS: Downgrade = {
  name: "built-in tools with functions",
  grounding: true,
  applies: (c) => toolList(c).some(isBuiltIn) && toolList(c).some((t) => t.functionDeclarations?.length),
  strip: (c) => ({ ...c, tools: toolList(c).filter((t) => !isBuiltIn(t)) }),
};

/** A JSON schema for the answer in a request that also has tools. */
export const SCHEMA_WITH_TOOLS: Downgrade = {
  name: "JSON schema with tools",
  applies: (c) => c.responseJsonSchema !== undefined && toolList(c).length > 0,
  strip: ({ responseJsonSchema: _schema, responseMimeType: _mime, ...c }) => c,
};

/** A JSON schema for the answer: the answer is still asked for as JSON, and checked with zod either way. */
export const RESPONSE_SCHEMA: Downgrade = {
  name: "JSON schema",
  applies: (c) => c.responseJsonSchema !== undefined,
  strip: ({ responseJsonSchema: _schema, ...c }) => c,
};

/** A thinking level (older models take a token budget instead): without it the model thinks at its default. */
export const THINKING_LEVEL: Downgrade = {
  name: "thinking level",
  applies: (c) => c.thinkingConfig?.thinkingLevel !== undefined,
  strip: ({ thinkingConfig: _thinking, ...c }) => c,
};

/** Google Maps grounding (not offered by every model or location). */
export const MAPS_GROUNDING: Downgrade = {
  name: "Google Maps grounding",
  grounding: true,
  applies: (c) => toolList(c).some((t) => t.googleMaps),
  strip: (c) => ({ ...c, tools: toolList(c).filter((t) => !t.googleMaps) }),
};

/** Google Search grounding (the link lookup keeps URL context, which reads the linked page itself). */
export const SEARCH_GROUNDING: Downgrade = {
  name: "Google Search grounding",
  grounding: true,
  applies: (c) => toolList(c).some((t) => t.googleSearch),
  strip: (c) => ({ ...c, tools: toolList(c).filter((t) => !t.googleSearch) }),
};

export interface Downgrades {
  /** The config with every feature already known to fail taken out. */
  prepare(config: GenerateContentConfig): GenerateContentConfig;
  /** Sends with `send`, dropping optional features one at a time while the request is turned down. */
  send<T>(config: GenerateContentConfig, send: (config: GenerateContentConfig) => Promise<T>): Promise<T>;
  /** Features turned off so far, for logs and tests. */
  off(): string[];
}

export function createDowngrades(options: Downgrade[], onDrop?: (feature: string, error: unknown) => void): Downgrades {
  const off = new Set<string>();
  const prepare = (config: GenerateContentConfig) =>
    options.reduce((c, d) => (off.has(d.name) && d.applies(c) ? d.strip(c) : c), config);
  return {
    prepare,
    off: () => [...off],
    async send(config, send) {
      let current = prepare(config);
      for (;;) {
        try {
          return await send(current);
        } catch (error) {
          if (!(error instanceof ApiError) || (error.status !== 400 && error.status !== 403)) throw error;
          const next = options.find((d) => !off.has(d.name) && d.applies(current) && (error.status === 400 || d.grounding));
          if (!next) throw error;
          off.add(next.name);
          onDrop?.(next.name, error);
          current = next.strip(current);
        }
      }
    },
  };
}

// --- reading responses -----------------------------------------------------------

/** The answer's text, without thought summaries. */
export const textOf = (parts: readonly Part[] | undefined) =>
  (parts ?? [])
    .filter((p) => typeof p.text === "string" && !p.thought)
    .map((p) => p.text)
    .join("");

/** JSON from a text answer, allowing a ```json fence around it. Throws when it isn't JSON. */
export function parseJsonText(text: string): unknown {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const body = fenced ? fenced[1]! : trimmed;
  try {
    return JSON.parse(body);
  } catch {
    // An answer with a sentence around the JSON: take the outermost object.
    const start = body.indexOf("{");
    const end = body.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(body.slice(start, end + 1));
    throw new SyntaxError("Not JSON");
  }
}

/**
 * Parts streamed in many chunks, joined into the model's turn. Adjacent plain text is merged; a part that carries a
 * thought signature, a function call or anything else stays as it came, because Gemini needs those back unchanged
 * in the next request.
 */
export function joinParts(parts: readonly Part[]): Part[] {
  const out: Part[] = [];
  for (const part of parts) {
    const last = out.at(-1);
    const plain = (p: Part) => typeof p.text === "string" && Object.keys(p).every((k) => k === "text" || (k === "thought" && !p.thought));
    if (last && plain(last) && plain(part)) out[out.length - 1] = { text: `${last.text}${part.text}` };
    else out.push({ ...part });
  }
  return out;
}

/** The model's turn as Gemini wants it back in history. */
export const modelTurn = (parts: Part[]): Content => ({ role: "model", parts });

/** Why a finished response can't be used, or null when it can. */
export function blocked(finishReason: string | undefined): "refused" | "cut_off" | "malformed" | null {
  switch (finishReason) {
    case "SAFETY":
    case "PROHIBITED_CONTENT":
    case "BLOCKLIST":
    case "SPII":
    case "RECITATION":
    case "MODEL_ARMOR":
      return "refused";
    case "MAX_TOKENS":
      return "cut_off";
    case "MALFORMED_FUNCTION_CALL":
    case "MALFORMED_RESPONSE":
    case "UNEXPECTED_TOOL_CALL":
    case "MISSING_THOUGHT_SIGNATURE":
      return "malformed";
    default:
      return null;
  }
}
