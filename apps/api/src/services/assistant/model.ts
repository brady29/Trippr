import { ApiError, FunctionCallingConfigMode, ThinkingLevel, type Content, type FunctionDeclaration, type GenerateContentConfig, type GroundingMetadata, type Part } from "@google/genai";
import type { AssistantCitation } from "@gadaboo/contracts";
import { BUILT_IN_WITH_FUNCTIONS, THINKING_LEVEL, createDowngrades, joinParts, type Gemini } from "../gemini/client";

/** What the model streams while it answers one request. */
export type ModelEvent =
  | { type: "text"; text: string }
  /** A server-side tool (Google Search) ran. */
  | { type: "server_tool"; name: string }
  | { type: "citation"; citation: AssistantCitation };

export interface ModelRequest {
  /** The instructions, the trip snapshot, and who is asking, in that order. */
  system: string[];
  /** The trip's own lookups (and propose_changes for editors). */
  functions: FunctionDeclaration[];
  /** Google Search grounding, for facts the trip doesn't hold. */
  webSearch: boolean;
  contents: Content[];
  maxTokens: number;
  /** "none" for the last request once the question's tool budget is spent. */
  toolChoice: "auto" | "none";
}

export interface ModelTurn {
  /** The model's parts, as Gemini wants them back (thought signatures included). */
  parts: Part[];
  finishReason?: string;
}

/**
 * One model request: stream it, report events, return the finished turn.
 * The tool loop lives in the assistant service, so tests swap this for a
 * scripted fake and the real tools still run.
 */
export interface AssistantModel {
  name: string;
  turn(request: ModelRequest, emit: (event: ModelEvent) => void, signal: AbortSignal): Promise<ModelTurn>;
}

/** Web pages Google Search grounding used, with the sentence each one backs when Gemini says. */
export function citationsFrom(meta: GroundingMetadata | undefined): AssistantCitation[] {
  const chunks = meta?.groundingChunks ?? [];
  const out = new Map<string, AssistantCitation>();
  for (const support of meta?.groundingSupports ?? []) {
    for (const i of support.groundingChunkIndices ?? []) {
      const web = chunks[i]?.web;
      if (web?.uri && !out.has(web.uri)) out.set(web.uri, { url: web.uri, title: web.title ?? web.domain ?? null, citedText: support.segment?.text ?? null });
    }
  }
  for (const chunk of chunks) {
    const web = chunk.web;
    if (web?.uri && !out.has(web.uri)) out.set(web.uri, { url: web.uri, title: web.title ?? web.domain ?? null, citedText: null });
  }
  return [...out.values()];
}

/** Gemini, streamed, with Google Search grounding next to the trip's tools. */
export function createGeminiAssistantModel(gemini: Gemini, options: { model: string; log?: (feature: string, error: unknown) => void }): AssistantModel {
  const downgrades = createDowngrades([BUILT_IN_WITH_FUNCTIONS, THINKING_LEVEL], options.log);

  async function attempt(request: ModelRequest, emit: (event: ModelEvent) => void, signal: AbortSignal): Promise<ModelTurn> {
    let emittedText = false;
    const config: GenerateContentConfig = {
      systemInstruction: request.system.join("\n\n"),
      // A request with no functions (transcribing a voice message) sends no function tool at all.
      tools: [...(request.functions.length ? [{ functionDeclarations: request.functions }] : []), ...(request.webSearch ? [{ googleSearch: {} }] : [])],
      ...(request.functions.length
        ? { toolConfig: { functionCallingConfig: { mode: request.toolChoice === "none" ? FunctionCallingConfigMode.NONE : FunctionCallingConfigMode.AUTO } } }
        : {}),
      // Members wait on a phone: a short think, then the answer.
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      maxOutputTokens: request.maxTokens,
      abortSignal: signal,
    };
    try {
      const stream = await downgrades.send(config, (c) => gemini.client.models.generateContentStream({ model: options.model, contents: request.contents, config: c }));
      const parts: Part[] = [];
      const cited = new Set<string>();
      let searched = false;
      let finishReason: string | undefined;
      for await (const chunk of stream) {
        const candidate = chunk.candidates?.[0];
        for (const part of candidate?.content?.parts ?? []) {
          parts.push(part);
          if (part.text && !part.thought) {
            emittedText = true;
            emit({ type: "text", text: part.text });
          }
        }
        const meta = candidate?.groundingMetadata;
        if (!searched && (meta?.webSearchQueries?.length || meta?.groundingChunks?.some((c) => c.web))) {
          searched = true;
          emit({ type: "server_tool", name: "web_search" });
        }
        for (const citation of citationsFrom(meta)) {
          if (cited.has(citation.url)) continue;
          cited.add(citation.url);
          emit({ type: "citation", citation });
        }
        if (candidate?.finishReason) finishReason = candidate.finishReason;
      }
      return { parts: joinParts(parts), finishReason };
    } catch (error) {
      throw Object.assign(error as object, { emittedText });
    }
  }

  return {
    name: options.model,
    async turn(request, emit, signal) {
      for (let tries = 0; ; tries++) {
        try {
          return await attempt(request, emit, signal);
        } catch (error) {
          // API errors (rate limits, overload, bad requests) and aborts are final.
          // Anything else is a dropped connection: re-issue once, unless part of
          // the answer already went out.
          const emittedText = Boolean((error as { emittedText?: boolean }).emittedText);
          if (error instanceof ApiError || signal.aborted || emittedText || tries >= 1) throw error;
        }
      }
    },
  };
}
