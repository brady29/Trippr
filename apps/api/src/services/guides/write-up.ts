import { ThinkingLevel } from "@google/genai";
import { mentionMarkdown } from "@gadaboo/rules";
import { z } from "zod/v4";
import { createDowngrades, parseJsonText, RESPONSE_SCHEMA, textOf, THINKING_LEVEL, type Gemini } from "../gemini/client";

/**
 * "Write it up" (spec feature 10, part 3): a finished trip becomes one draft guide per city, built from what the group
 * planned, voted up and commented on there. The words are the member's own comments. A model may put the places in a
 * better order, and that is all it does: it answers with the refs it was given, and the text is put together here.
 * Without a model (or when it fails) the places are listed in the order they were planned.
 */

/** One place in a city's write-up. */
export interface WriteUpItem {
  activityId: string;
  title: string;
  /** Planned on the current route, and on which trip day if it was given one. */
  planned: boolean;
  day: number | null;
  /** Yes votes. */
  ups: number;
  /** The member's own comments on it, oldest first. */
  notes: string[];
}

export interface WriteUpCity {
  cityCode: string;
  cityName: string;
  items: WriteUpItem[];
}

/** Puts each city's places in order. Answers refs ("1", "2", ...) by city code; anything else is ignored. */
export interface GuideOrderer {
  order(cities: { cityCode: string; cityName: string; items: { ref: string; title: string; planned: boolean; day: number | null; notes: string[] }[] }[]): Promise<Record<string, string[]>>;
}

/** Planned ones by day first, then the most liked; the title breaks ties so the order never wobbles. */
export function plannedOrder(items: WriteUpItem[]): WriteUpItem[] {
  return [...items].sort(
    (a, b) =>
      Number(b.planned) - Number(a.planned) ||
      (a.day ?? Number.MAX_SAFE_INTEGER) - (b.day ?? Number.MAX_SAFE_INTEGER) ||
      b.ups - a.ups ||
      a.title.localeCompare(b.title),
  );
}

/**
 * The model's order applied: refs it named first (each once, unknown ones dropped), then anything it left out in
 * the planned order. So a model can reorder, but never lose or invent a place.
 */
export function applyOrder(items: WriteUpItem[], refs: readonly unknown[] | undefined): WriteUpItem[] {
  const fallback = plannedOrder(items);
  if (!refs?.length) return fallback;
  const byRef = new Map(items.map((item, i) => [String(i + 1), item]));
  const out: WriteUpItem[] = [];
  for (const ref of refs) {
    const item = byRef.get(String(ref));
    if (item && !out.includes(item)) out.push(item);
  }
  return [...out, ...fallback.filter((item) => !out.includes(item))];
}

/** A comment as one line of a bullet: spaces tidied, and no Markdown heading or list starts inside it. */
const asLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** The draft's text: one bullet per place, linked to the idea, with the member's own words after it. */
export function writeUpMarkdown(items: WriteUpItem[]): string {
  return items
    .map((item) => {
      const words = item.notes.map(asLine).filter(Boolean).join(" ");
      return `- ${mentionMarkdown(item.activityId, item.title)}${words ? `: ${words}` : ""}`;
    })
    .join("\n");
}

export const writeUpTitle = (cityName: string) => `${cityName} guide`;

// --- Gemini -----------------------------------------------------------------------------------------------------

const SYSTEM = `You put the places from one group trip in a good order for a short city guide.
For each city you get places with a ref, a title, whether the group planned it, the trip day it was planned for, and the traveller's own notes.
Order them so a reader could follow them: planned days first and in day order, places that go together side by side.
Answer with JSON only: {"cities": [{"cityCode": "...", "order": ["2", "1", ...]}]}.
Use only the refs and city codes you were given. Write no other words.`;

const answerSchema = z.object({
  cities: z.array(z.object({ cityCode: z.string(), order: z.array(z.string()) })),
});

const ANSWER_JSON_SCHEMA = (() => {
  const { $schema: _ignored, ...schema } = z.toJSONSchema(answerSchema) as Record<string, unknown>;
  return schema;
})();

/** The orderer on Gemini (every call goes through the AI budget's meter, since `gemini` is the metered client). */
export function createGeminiOrderer(gemini: Gemini, options: { model: string }): GuideOrderer {
  const downgrades = createDowngrades([RESPONSE_SCHEMA, THINKING_LEVEL]);
  return {
    async order(cities) {
      const input = cities.map((c) => ({
        cityCode: c.cityCode,
        city: c.cityName,
        places: c.items.map((i) => ({ ref: i.ref, title: i.title, planned: i.planned, day: i.day, notes: i.notes.map((n) => n.slice(0, 400)) })),
      }));
      const response = await downgrades.send(
        {
          systemInstruction: SYSTEM,
          responseMimeType: "application/json",
          responseJsonSchema: ANSWER_JSON_SCHEMA,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          maxOutputTokens: 4000,
        },
        (config) => gemini.client.models.generateContent({ model: options.model, contents: [{ role: "user", parts: [{ text: JSON.stringify(input) }] }], config }),
      );
      const parsed = answerSchema.safeParse(parseJsonText(textOf(response.candidates?.[0]?.content?.parts)));
      if (!parsed.success) throw new Error("The model's order couldn't be read");
      return Object.fromEntries(parsed.data.cities.map((c) => [c.cityCode, c.order]));
    },
  };
}
