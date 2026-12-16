/** A Gemini whose SDK client answers from a list and records every request: no network. */
import { ApiError, type GenerateContentParameters, type GenerateContentResponse } from "@google/genai";
import type { Gemini } from "../src/ai/gemini";

export type Reply = Partial<GenerateContentResponse> | Error;

/**
 * Each request takes the next reply (an Error is thrown). A streamed request yields the next entry of `stream` as its
 * chunks when there is one, and otherwise the reply itself as its only chunk.
 */
export function stub(replies: Reply[], stream: Partial<GenerateContentResponse>[][] = []) {
  const sent: GenerateContentParameters[] = [];
  const record = (params: GenerateContentParameters) => sent.push(structuredClone({ ...params, config: { ...params.config, abortSignal: undefined } }));
  const next = () => {
    const r = replies.shift();
    if (!r) throw new Error("no reply left");
    if (r instanceof Error) throw r;
    return r as GenerateContentResponse;
  };
  const gemini = {
    backend: "vertex",
    client: {
      models: {
        async generateContent(params: GenerateContentParameters) {
          record(params);
          return next();
        },
        async generateContentStream(params: GenerateContentParameters) {
          record(params);
          const r = next();
          const chunks = stream.length ? stream.shift()! : [r];
          return (async function* () {
            for (const c of chunks) yield c as GenerateContentResponse;
          })();
        },
      },
    },
  } as unknown as Gemini;
  return { gemini, sent };
}

export const badRequest = () => new ApiError({ message: "Invalid argument", status: 400 });
export const billing = () => new ApiError({ message: "Access requires an eligible paid billing account in a supported region", status: 403 });

export const answer = (text: string, extra: Record<string, unknown> = {}): Partial<GenerateContentResponse> => ({
  candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP" as never, ...extra }],
});
