import { FunctionCallingConfigMode, ThinkingLevel, type Content, type FunctionCall, type FunctionDeclaration, type GenerateContentConfig, type GroundingChunk, type Part, type Tool } from "@google/genai";
import { INTEREST_LABEL, PACE_LABEL, STYLE_LABELS, safeWebUrl } from "@gadaboo/rules";
import { BUILT_IN_WITH_FUNCTIONS, MAPS_GROUNDING, SCHEMA_WITH_TOOLS, THINKING_LEVEL, blocked, createDowngrades, modelTurn, parseJsonText, textOf, type Gemini } from "../gemini/client";
import { planSchema, type Plan, type Planner, type PlannerInput, type PlannerTools } from "./types";

/**
 * Trip setup with Gemini: a small agent that reads the group's quiz, looks things up with Gadaboo's own data (city
 * search, the best-known cities of a country, what a day costs there, neighbourhoods Gadaboo already knows, how long
 * and how much it is between two places), checks real places with Google Maps and Google Search grounding, and
 * answers with a plan: cities with nights, where to stay, ideas and tips. It runs on Vertex AI with the service
 * account's credentials. The dates are worked out afterwards by rules (fitRoute), so a must-do can't land on the
 * wrong day.
 */

/** A place Google Maps grounding returned while planning: where the Maps links on ideas come from. */
export interface MapsPlace {
  title: string;
  uri: string;
  placeId: string | null;
}

export interface PlannerTurn {
  /** The model's parts, unchanged (thought signatures included), to send back next turn. */
  parts: Part[];
  finishReason?: string;
  /** Places Google Maps grounding found in this turn. */
  places?: MapsPlace[];
}

export interface PlannerRequest {
  system: string;
  /** Gadaboo's own lookups. */
  functions: FunctionDeclaration[];
  /** Google Maps and Google Search grounding. */
  grounding: Tool[];
  contents: Content[];
  /** NONE on the last round, so the model answers with what it has. */
  toolMode: "AUTO" | "NONE";
  outputSchema: Record<string, unknown>;
}

/** One model request. Tests swap this for a scripted fake; the tools and the loop still run for real. */
export interface PlannerModel {
  name: string;
  turn(request: PlannerRequest, signal: AbortSignal): Promise<PlannerTurn>;
}

/** Maps places in a response's grounding metadata. */
export function mapsPlaces(chunks: readonly GroundingChunk[] | undefined): MapsPlace[] {
  const out: MapsPlace[] = [];
  for (const chunk of chunks ?? []) {
    const uri = safeWebUrl(chunk.maps?.uri);
    if (chunk.maps?.title && uri) out.push({ title: chunk.maps.title, uri, placeId: chunk.maps.placeId ?? null });
  }
  return out;
}

/** One model request, for the logs: how long it took and what it asked for. */
export interface PlannerRound {
  model: string;
  ms: number;
  functionCalls: string[];
  finishReason: string | null;
  promptTokens: number | null;
  thoughtTokens: number | null;
  outputTokens: number | null;
  mapsPlaces: number;
}

export interface PlannerModelOptions {
  model: string;
  /** How hard the model thinks on each round (default low). */
  thinking?: "minimal" | "low" | "medium" | "high";
  /** A request feature the model turned down; the planner goes on without it. */
  log?: (feature: string, error: unknown) => void;
  /** Called after every model request. */
  onRound?: (round: PlannerRound) => void;
  /**
   * How long one request may take, in milliseconds. Vertex can sit for a minute or two before the round that
   * writes the plan starts answering, so this is the planner's whole time limit rather than the client's shorter
   * default: the SDK sends it to Vertex as the server deadline, and a shorter one ends a healthy round with a 504.
   * The planner's own time limit still stops the run.
   */
  timeoutMs?: number;
}

const THINKING: Record<NonNullable<PlannerModelOptions["thinking"]>, ThinkingLevel> = {
  minimal: ThinkingLevel.MINIMAL,
  low: ThinkingLevel.LOW,
  medium: ThinkingLevel.MEDIUM,
  high: ThinkingLevel.HIGH,
};

/** Gemini on Vertex AI (or the Gemini Developer API in local development). */
export function createGeminiPlannerModel(gemini: Gemini, options: PlannerModelOptions): PlannerModel {
  const downgrades = createDowngrades([MAPS_GROUNDING, BUILT_IN_WITH_FUNCTIONS, SCHEMA_WITH_TOOLS, THINKING_LEVEL], options.log);
  return {
    name: options.model,
    async turn(request, signal) {
      const config: GenerateContentConfig = {
        systemInstruction: request.system,
        tools: [{ functionDeclarations: request.functions }, ...request.grounding],
        toolConfig: { functionCallingConfig: { mode: request.toolMode === "NONE" ? FunctionCallingConfigMode.NONE : FunctionCallingConfigMode.AUTO } },
        responseMimeType: "application/json",
        responseJsonSchema: request.outputSchema,
        maxOutputTokens: 16000,
        thinkingConfig: { thinkingLevel: THINKING[options.thinking ?? "low"] },
        abortSignal: signal,
        ...(options.timeoutMs ? { httpOptions: { timeout: options.timeoutMs } } : {}),
      };
      const started = Date.now();
      const response = await downgrades.send(config, (c) => gemini.client.models.generateContent({ model: options.model, contents: request.contents, config: c }));
      const candidate = response.candidates?.[0];
      const parts = candidate?.content?.parts ?? [];
      const places = mapsPlaces(candidate?.groundingMetadata?.groundingChunks);
      const usage = response.usageMetadata;
      options.onRound?.({
        model: options.model,
        ms: Date.now() - started,
        functionCalls: parts.flatMap((p) => (p.functionCall?.name ? [p.functionCall.name] : [])),
        finishReason: candidate?.finishReason ?? null,
        promptTokens: usage?.promptTokenCount ?? null,
        thoughtTokens: usage?.thoughtsTokenCount ?? null,
        outputTokens: usage?.candidatesTokenCount ?? null,
        mapsPlaces: places.length,
      });
      return { parts, finishReason: candidate?.finishReason, places };
    },
  };
}

const FUNCTIONS: FunctionDeclaration[] = [
  {
    name: "search_places",
    description:
      "Find cities and towns Gadaboo knows by name, airport code or country name. Returns each place's three-letter city code, which every other tool and the final plan use. Search before using a city you haven't seen a code for.",
    parametersJsonSchema: {
      type: "object",
      properties: { query: { type: "string", description: "A place name, code or country, e.g. 'Kyoto' or 'Vietnam'." } },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "cities_in_country",
    description:
      "The best-known cities of one country, biggest and best-covered first, with how many ideas Gadaboo has there. Use it when the group named a country rather than cities.",
    parametersJsonSchema: {
      type: "object",
      properties: {
        country_iso: { type: "string", description: "Two-letter country code, e.g. JP." },
        limit: { type: "integer", description: "How many cities, 1 to 20." },
      },
      required: ["country_iso", "limit"],
      additionalProperties: false,
    },
  },
  {
    name: "city_details",
    description:
      "For up to 12 city codes: country, what one person's day costs there at the group's comfort level (CAD, stay + food + activities + getting around), whether it has an airport and trains, how many ideas Gadaboo has, and neighbourhoods Gadaboo already suggests staying in. Use it to check budget fit and to choose stays.",
    parametersJsonSchema: {
      type: "object",
      properties: { city_codes: { type: "array", items: { type: "string" } } },
      required: ["city_codes"],
      additionalProperties: false,
    },
  },
  {
    name: "travel_between",
    description:
      "Distance and the best ways between two places, with door-to-door hours and one-way cost per person in CAD (flights already in the group's cabin class). Use 'HOME' as `from` for the group's home city.",
    parametersJsonSchema: {
      type: "object",
      properties: { from: { type: "string" }, to: { type: "string" } },
      required: ["from", "to"],
      additionalProperties: false,
    },
  },
];

/** The final answer's shape for structured output. The planSchema check afterwards adds the limits. */
const OUTPUT_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    summary: { type: "string" },
    cities: {
      type: "array",
      items: {
        type: "object",
        properties: { cityCode: { type: "string" }, nights: { type: "integer" }, why: { type: "string" } },
        required: ["cityCode", "nights", "why"],
        additionalProperties: false,
      },
    },
    stays: {
      type: "array",
      items: {
        type: "object",
        properties: {
          cityCode: { type: "string" },
          name: { type: "string" },
          why: { type: "string" },
          vibes: { type: "array", items: { type: "string" } },
        },
        required: ["cityCode", "name", "why", "vibes"],
        additionalProperties: false,
      },
    },
    ideas: {
      type: "array",
      items: {
        type: "object",
        properties: {
          cityCode: { type: "string" },
          title: { type: "string" },
          tags: { type: "array", items: { type: "string" } },
          why: { type: "string" },
        },
        required: ["cityCode", "title", "tags", "why"],
        additionalProperties: false,
      },
    },
    tips: { type: "array", items: { type: "string" } },
  },
  required: ["summary", "cities", "stays", "ideas", "tips"],
  additionalProperties: false,
};

const SYSTEM = `You set up a new group trip in Gadaboo, a trip planner for friends travelling together. The group has just answered a short quiz. Your plan becomes their first route, the neighbourhoods they'll vote on for where to stay, and the ideas they'll swipe on, so it should feel like a thoughtful friend who knows these places drafted it.

How to work:
- Use Gadaboo's tools to look things up. Every city in your plan must use a three-letter city code that a tool returned; never guess a code.
- Use Google Maps to check that the neighbourhoods and places you suggest are real and well thought of, and Google Search for things like entry rules or events on their dates. Name places exactly as Google Maps does.
- Choose cities that fit the dates, the pace and the interests. The nights you give each city are a preference; Gadaboo's date rules fit them to the exact dates afterwards and place every must-do on its day, so include must-do cities in the order that makes geographic sense but don't do date arithmetic.
- Order cities so the trip flows from the home city without backtracking. Prefer trains where travel_between shows they're sensible.
- If the group set a budget, check it: roughly, nights × dailyPerPersonCad plus flights. If it's tight, choose cheaper places, fewer flights or fewer cities, and say so plainly in the summary. If the budget is flexible or unknown, plan for the comfort level they chose.
- Stays: one or two real, well-known neighbourhoods per city that suit the group (prefer the ones city_details lists when they fit), each with a one-sentence reason tied to their interests, comfort level or the route (near the station they arrive at, quiet, nightlife).
- Ideas: three to five specific, real places or experiences per city that match their interests: named places, not generic categories ("Fushimi Inari at sunrise", not "visit a shrine"). Tags are one or two short lowercase words from their interests.
- whoIsGoing, when given, describes the members from their own taste quizzes. Plan for the group as a whole: give each person something they'd love, and keep food ideas within what they won't eat.
- Tips: two to five short, practical points this route needs (visas or entry rules, rail passes, the season, booking ahead). No filler.
- The summary is two to four plain sentences to the group about the shape of the trip and any trade-off you made. No marketing language.
- Keep tool use focused: a handful of calls is usually enough. Then answer with the JSON plan and nothing else.`;

function brief(input: PlannerInput): string {
  const a = input.answers;
  const budget =
    input.budgetPerPerson != null
      ? `${input.budgetPerPerson} CAD per person for the whole trip, flights included`
      : a.budget.mode === "flexible"
        ? "flexible: comfort matters more than cost"
        : "not decided yet";
  return JSON.stringify(
    {
      trip: input.tripName,
      starts: input.startDate,
      homeBy: input.latestReturn,
      totalNights: input.totalNights ?? "not fixed; suggest a sensible length for the pace",
      travellers: input.travellers,
      home: input.home ? `${input.home.name} (${input.home.code}, ${input.home.countryIso})` : (input.homeName ?? "not given"),
      citiesTheyPicked: a.cityCodes,
      countriesTheyWant: a.countries,
      theirNotes: a.notes || null,
      interests: a.interests.map((i) => INTEREST_LABEL[i]),
      pace: `${PACE_LABEL[a.pace].title}: ${PACE_LABEL[a.pace].detail}`,
      budget,
      comfort: {
        stays: STYLE_LABELS.stay[input.style.stay - 1],
        food: STYLE_LABELS.food[input.style.food - 1],
        activities: STYLE_LABELS.activities[input.style.activities - 1],
        flights: STYLE_LABELS.flight[input.style.flight - 1],
      },
      mustDos: input.mustDos.map((m) => ({ city: `${m.cityName} (${m.cityCode})`, what: m.title, from: m.from, to: m.to })),
      ...(input.group?.length ? { whoIsGoing: input.group } : {}),
    },
    null,
    2,
  );
}

const MAX_ROUNDS = 10;

/** The route step's detail while the planner waits on the model after its lookups. */
export const WRITING_PROGRESS = "Putting the plan together. This can take a minute or two";

const GROUNDING: Tool[] = [{ googleMaps: {} }, { googleSearch: {} }];

const simple = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/**
 * The Maps place an idea names: the same name, or every word of the shorter name in the longer one (at least two
 * words, so "Market" alone matches nothing).
 */
export function matchPlace(title: string, places: readonly MapsPlace[]): MapsPlace | null {
  const t = simple(title);
  if (t.length < 4) return null;
  const exact = places.find((p) => simple(p.title) === t);
  if (exact) return exact;
  const words = new Set(t.split(" "));
  return (
    places.find((p) => {
      const other = new Set(simple(p.title).split(" "));
      const [small, big] = words.size <= other.size ? [words, other] : [other, words];
      return small.size >= 2 && [...small].every((w) => big.has(w));
    }) ?? null
  );
}

export function createGeminiPlanner(model: PlannerModel): Planner {
  return {
    kind: "gemini",
    model: model.name,
    async plan(input: PlannerInput, tools: PlannerTools, progress, signal): Promise<Plan> {
      const contents: Content[] = [{ role: "user", parts: [{ text: `Here is the group's quiz. Plan their trip.\n\n${brief(input)}` }] }];
      const places: MapsPlace[] = [];
      for (let round = 0; round < MAX_ROUNDS; round++) {
        const turn = await model.turn(
          { system: SYSTEM, functions: FUNCTIONS, grounding: GROUNDING, contents, toolMode: round === MAX_ROUNDS - 1 ? "NONE" : "AUTO", outputSchema: OUTPUT_SCHEMA },
          signal,
        );
        const problem = blocked(turn.finishReason);
        if (problem === "refused") throw new Error("The model declined to plan this trip");
        if (problem === "cut_off") throw new Error("The plan was cut off");
        if (problem === "malformed") throw new Error("The model's answer was malformed");
        places.push(...(turn.places ?? []));
        contents.push(modelTurn(turn.parts));
        const calls = turn.parts.filter((p) => p.functionCall);
        if (calls.length) {
          const results = await Promise.all(calls.map((p) => runTool(p.functionCall!, tools, progress)));
          contents.push({ role: "user", parts: results });
          // The next request can sit quietly for a minute or more (often the one that writes the plan), so the step
          // says what it is waiting on rather than still naming the last lookup.
          progress(WRITING_PROGRESS);
          continue;
        }
        let json: unknown;
        try {
          json = parseJsonText(textOf(turn.parts));
        } catch {
          throw new Error("The plan wasn't valid JSON");
        }
        const parsed = planSchema.safeParse(json);
        if (!parsed.success) throw new Error(`The plan didn't match the expected shape: ${parsed.error.issues[0]?.message ?? "unknown"}`);
        // Ideas Google Maps knows get its link, so the group can see the place before they vote.
        if (places.length) progress("Linking ideas to Google Maps");
        return {
          ...parsed.data,
          ideas: parsed.data.ideas.map((idea) => ({ ...idea, mapsUrl: matchPlace(idea.title, places)?.uri ?? null })),
        };
      }
      throw new Error("The planner used too many steps");
    },
  };
}

async function runTool(call: FunctionCall, tools: PlannerTools, progress: (detail: string) => void): Promise<Part> {
  const input = (call.args ?? {}) as Record<string, unknown>;
  const reply = (response: Record<string, unknown>): Part => ({ functionResponse: { id: call.id, name: call.name, response } });
  const str = (k: string) => (typeof input[k] === "string" ? (input[k] as string) : "");
  try {
    let result: unknown;
    switch (call.name) {
      case "search_places":
        progress(`Looking up ${str("query")}`);
        result = await tools.searchPlaces(str("query"));
        break;
      case "cities_in_country":
        progress(`Looking at cities in ${str("country_iso").toUpperCase()}`);
        result = await tools.citiesInCountry(str("country_iso"), typeof input.limit === "number" ? input.limit : 10);
        break;
      case "city_details": {
        const codes = Array.isArray(input.city_codes) ? input.city_codes.filter((c): c is string => typeof c === "string") : [];
        progress(`Checking costs and neighbourhoods in ${codes.slice(0, 4).join(", ")}${codes.length > 4 ? "…" : ""}`);
        result = await tools.cityDetails(codes);
        break;
      }
      case "travel_between":
        progress(`Working out ${str("from") === "HOME" ? "the flight from home" : str("from")} to ${str("to")}`);
        result = (await tools.travel(str("from"), str("to"))) ?? { error: "One of those codes isn't a place Gadaboo knows. Search for it first." };
        break;
      default:
        return reply({ error: `There is no tool called ${call.name}.` });
    }
    return reply({ output: result });
  } catch (error) {
    return reply({ error: `The lookup failed: ${error instanceof Error ? error.message : String(error)}` });
  }
}
