import { z } from "zod";
import { mulberry32 } from "../recommend/eval";
import type { Opinion } from "../recommend/model";
import { modelUrl, postJson, SpendCapReached, type Spend, type TokenSource, type VertexConfig } from "./vertex";

/**
 * Persona simulations (`pnpm persona-sims`): Gemini on Vertex AI invents groups of travelling friends, then plays each
 * member swiping through real catalogue cards, a session at a time, seeing the group's running tally on each card the way
 * the app shows it. The swipes become opinions for the replay evaluation (services/recommend/replay.ts) and for a fit of
 * the model's weights on far more opinions than one real trip has.
 *
 * What it is and is not: a language model's idea of how such people would swipe, from a card's text (title, category,
 * city, summary, price, time). Not real people, and it never sees the photos. It is a richer test than the geometric
 * simulation, whose hidden taste is built from the same vectors the model reads; real trips (the replay of an export, the
 * Data page) remain the judge.
 */

export interface SimCard {
  id: string;
  title: string;
  city: string;
  category: string;
  rank: number;
  summary: string | null;
  price: string | null;
  durationMin: number | null;
  bestTime: string | null;
}

export interface Persona {
  id: string;
  name: string;
  description: string;
}

export interface SimGroup {
  id: string;
  style: string;
  members: Persona[];
}

export type Decision = "yes" | "no" | "must" | "skip";

export interface SimSwipe {
  groupId: string;
  userId: string;
  cardId: string;
  decision: Decision;
  at: string;
}

/** One call to the language model: a JSON answer that `schema` accepts, and what it cost. */
export type Ask = <T>(request: { system: string; prompt: string; schema: Record<string, unknown>; parse: z.ZodType<T> }) => Promise<{ value: T; usd: number }>;

export interface PersonaOptions {
  groups: number;
  members: number;
  /** Swipe sessions per member; each is `cardsPerSession` cards from one city, in the catalogue's order. */
  sessions: number;
  cardsPerSession: number;
  seed: number;
  concurrency: number;
  /** Trip framing shown to the model. */
  trip: string;
}

export const DEFAULT_PERSONAS: PersonaOptions = {
  groups: 6,
  members: 5,
  sessions: 8,
  cardsPerSession: 12,
  seed: 20261130,
  concurrency: 4,
  trip: "a five-to-six-week graduation trip through East and Southeast Asia",
};

/** Group styles to spread the simulated groups across, so they are not all the same tourists. */
export const STYLES = [
  "food-obsessed friends who plan days around markets and street food",
  "history and architecture fans who love museums, temples and old towns",
  "outdoorsy friends who want hikes, viewpoints, beaches and parks",
  "nightlife-loving friends who sleep late and go out late",
  "budget backpackers who avoid anything pricey or touristy",
  "a mixed group that disagrees: a foodie, a museum person, a hiker, a shopper and someone who just wants to relax",
  "photographers and design lovers chasing striking views and modern architecture",
  "slow travellers who prefer a few calm, local places to famous crowded sights",
];

const groupSchema = z.object({
  members: z
    .array(z.object({ name: z.string().min(1).max(60), description: z.string().min(10).max(600) }))
    .min(1),
});

const GROUP_JSON_SCHEMA = {
  type: "OBJECT",
  properties: {
    members: {
      type: "ARRAY",
      items: { type: "OBJECT", properties: { name: { type: "STRING" }, description: { type: "STRING" } }, required: ["name", "description"] },
    },
  },
  required: ["members"],
};

const swipeSchema = z.object({ decisions: z.array(z.object({ id: z.string(), decision: z.enum(["yes", "no", "must", "skip"]) })) });

const SWIPE_JSON_SCHEMA = {
  type: "OBJECT",
  properties: {
    decisions: {
      type: "ARRAY",
      items: { type: "OBJECT", properties: { id: { type: "STRING" }, decision: { type: "STRING", enum: ["yes", "no", "must", "skip"] } }, required: ["id", "decision"] },
    },
  },
  required: ["decisions"],
};

const SYSTEM = [
  "You simulate real people using a group trip planner. Stay in character: each person has their own tastes, budget and energy,",
  "and real people say no to plenty, even to famous places. Answer only with JSON that matches the schema.",
].join(" ");

export function groupPrompt(style: string, members: number, trip: string): string {
  return [
    `Invent a group of ${members} friends planning ${trip}. The group: ${style}.`,
    `For each person give a first name and two or three sentences on what they enjoy, what they avoid, their budget and their pace.`,
    "Make them different from each other in at least one way that would change what they swipe yes on.",
  ].join("\n");
}

export function cardLine(card: SimCard, tally: { yes: number; no: number }): string {
  const bits = [
    `id ${card.id}`,
    `${card.title} (${card.category.replace(/_/g, " ")}, ${card.city})`,
    card.summary ? `"${card.summary}"` : null,
    card.price ? `price ${card.price}` : null,
    card.durationMin ? `about ${card.durationMin} min` : null,
    card.bestTime && card.bestTime !== "any" ? `best in the ${card.bestTime}` : null,
    tally.yes + tally.no ? `group so far: ${tally.yes} yes, ${tally.no} no` : "nobody in the group has voted yet",
  ];
  return `- ${bits.filter(Boolean).join("; ")}`;
}

export function swipePrompt(group: SimGroup, member: Persona, city: string, lines: string[], trip: string): string {
  const friends = group.members.filter((m) => m.id !== member.id).map((m) => m.name).join(", ");
  return [
    `You are ${member.name}: ${member.description}`,
    `You are planning ${trip} with ${friends}.`,
    `You are swiping through ideas for ${city} in the group's planner. For each card decide:`,
    `"yes" (I'd go), "no" (not for me), "must" (a highlight I really want; use rarely), or "skip" (can't tell or don't care).`,
    "",
    ...lines,
    "",
    "Give one decision for every id above.",
  ].join("\n");
}

/**
 * Runs the simulation. Calls to the model go through `ask`; a spend cap that is reached stops new calls and returns what
 * was gathered. Deterministic apart from the model's answers: the same seed deals the same decks in the same order.
 */
export async function runPersonaSims(
  deps: { ask: Ask; spend: Spend; log: { info(obj: unknown, msg?: string): void; warn(obj: unknown, msg?: string): void } },
  cards: readonly SimCard[],
  partial: Partial<PersonaOptions> = {},
) {
  const options = { ...DEFAULT_PERSONAS, ...partial };
  const random = mulberry32(options.seed);
  const cities = [...new Set(cards.map((c) => c.city))].sort();
  const byCity = new Map(cities.map((c) => [c, cards.filter((k) => k.city === c).sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id))]));
  let stopped = false;
  const groups: SimGroup[] = [];
  const swipes: SimSwipe[] = [];
  let failedCalls = 0;

  const call = async <T>(request: Parameters<Ask>[0] & { parse: z.ZodType<T> }): Promise<T | null> => {
    if (stopped) return null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { value, usd } = await deps.ask(request);
        deps.spend.add(usd);
        return value;
      } catch (error) {
        if (error instanceof SpendCapReached) {
          stopped = true;
          return null;
        }
        if (attempt === 1) {
          failedCalls++;
          deps.log.warn({ err: error instanceof Error ? error.message : String(error) }, "a model call failed twice");
        }
      }
    }
    return null;
  };

  // The groups, one call each.
  const styles = Array.from({ length: options.groups }, (_, i) => STYLES[i % STYLES.length]!);
  const made = await Promise.all(
    styles.map(async (style, g) => {
      const answer = await call({ system: SYSTEM, prompt: groupPrompt(style, options.members, options.trip), schema: GROUP_JSON_SCHEMA, parse: groupSchema });
      if (!answer) return null;
      const members = answer.members.slice(0, options.members).map((m, i) => ({ id: `g${g + 1}-m${i + 1}`, name: m.name, description: m.description }));
      return { id: `g${g + 1}`, style, members } satisfies SimGroup;
    }),
  );
  for (const g of made) if (g) groups.push(g);
  deps.log.info({ groups: groups.length, spent: Math.round(deps.spend.spent * 100) / 100 }, "persona groups made");

  // The swipes: groups in parallel, each group's members taking turns so the tallies they see build up.
  let clock = Date.UTC(2026, 10, 1);
  const tick = () => new Date((clock += 60_000)).toISOString();
  const sessionPlans = groups.map((g) => ({
    group: g,
    plan: Array.from({ length: options.sessions }, () => g.members.map((m) => ({ member: m, city: cities[Math.floor(random() * cities.length)]! }))).flat(),
  }));
  let next = 0;
  const worker = async () => {
    while (next < sessionPlans.length && !stopped) {
      const { group, plan } = sessionPlans[next++]!;
      const seen = new Map(group.members.map((m) => [m.id, new Set<string>()]));
      const tally = new Map<string, { yes: number; no: number }>();
      for (const { member, city } of plan) {
        if (stopped) break;
        const deck = byCity.get(city)!.filter((c) => !seen.get(member.id)!.has(c.id)).slice(0, options.cardsPerSession);
        if (!deck.length) continue;
        const lines = deck.map((c) => cardLine(c, tally.get(c.id) ?? { yes: 0, no: 0 }));
        const answer = await call({ system: SYSTEM, prompt: swipePrompt(group, member, city, lines, options.trip), schema: SWIPE_JSON_SCHEMA, parse: swipeSchema });
        if (!answer) continue;
        const said = new Map(answer.decisions.map((d) => [d.id, d.decision]));
        for (const card of deck) {
          const decision = said.get(card.id);
          if (!decision) continue; // the model left it out: as if never shown
          seen.get(member.id)!.add(card.id);
          swipes.push({ groupId: group.id, userId: member.id, cardId: card.id, decision, at: tick() });
          const t = tally.get(card.id) ?? { yes: 0, no: 0 };
          if (decision === "yes" || decision === "must") t.yes++;
          if (decision === "no") t.no++;
          tally.set(card.id, t);
        }
      }
      deps.log.info({ group: group.id, swipes: swipes.filter((s) => s.groupId === group.id).length, spent: Math.round(deps.spend.spent * 100) / 100 }, "group done");
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(options.concurrency, sessionPlans.length)) }, worker));

  return { groups, swipes, spent: deps.spend.spent, calls: deps.spend.calls, failedCalls, stoppedByCap: stopped };
}

/** Swipes as the model's opinions: yes and must do are yes (a must do counts `mustWeight`), no is no, skips are left out. */
export function opinionsFromSwipes(swipes: readonly SimSwipe[], mustWeight = 2): Opinion[] {
  return swipes
    .filter((s) => s.decision !== "skip")
    .map((s) => ({ userId: s.userId, placeId: s.cardId, value: s.decision === "no" ? -1 : 1, weight: s.decision === "must" ? mustWeight : 1, at: s.at }));
}

/** Each group on its own: the replay is run per group (a trip), since the model is fitted per trip in the app. */
export function byGroup(swipes: readonly SimSwipe[]): Map<string, SimSwipe[]> {
  const out = new Map<string, SimSwipe[]>();
  for (const s of swipes) out.set(s.groupId, [...(out.get(s.groupId) ?? []), s]);
  return out;
}

// --- Gemini on Vertex AI -------------------------------------------------------------------------

export interface GeminiPrices {
  /** USD per million input tokens. */
  input: number;
  /** USD per million output tokens (thinking tokens are billed as output). */
  output: number;
}

/** An `Ask` backed by Gemini's generateContent with a JSON response schema. Checks the cap before each call. */
export function geminiAsk(options: {
  vertex: VertexConfig;
  model: string;
  token: TokenSource;
  spend: Spend;
  prices: GeminiPrices;
  temperature?: number;
  /** Thinking tokens allowed (0 turns thinking off on models that allow it); unset leaves the model's default. */
  thinkingBudget?: number;
  fetchImpl?: typeof fetch;
}): Ask {
  const url = modelUrl(options.vertex, options.model, "generateContent");
  return async ({ system, prompt, schema, parse }) => {
    // A rough upper estimate (4 characters a token, a generous answer) so the cap is never crossed by much.
    const estimate = ((system.length + prompt.length) / 4 / 1e6) * options.prices.input + (3000 / 1e6) * options.prices.output;
    options.spend.reserve(estimate);
    const generationConfig: Record<string, unknown> = { responseMimeType: "application/json", responseSchema: schema, temperature: options.temperature ?? 0.9 };
    if (options.thinkingBudget !== undefined) generationConfig.thinkingConfig = { thinkingBudget: options.thinkingBudget };
    const answer = await postJson<{
      candidates?: { content?: { parts?: { text?: string }[] } }[];
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
    }>(url, { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig }, { token: options.token, ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) });
    const u = answer.usageMetadata ?? {};
    const usd = ((u.promptTokenCount ?? 0) / 1e6) * options.prices.input + (((u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0)) / 1e6) * options.prices.output;
    const text = answer.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      options.spend.add(usd);
      throw new Error(`the model's answer was not JSON: ${text.slice(0, 120)}`);
    }
    const value = parse.safeParse(parsed);
    if (!value.success) {
      options.spend.add(usd);
      throw new Error(`the model's answer did not match the schema: ${value.error.message.slice(0, 200)}`);
    }
    return { value: value.data, usd };
  };
}
