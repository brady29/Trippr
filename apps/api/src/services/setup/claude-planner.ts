import Anthropic from "@anthropic-ai/sdk";
import { AnthropicVertex } from "@anthropic-ai/vertex-sdk";
import { INTEREST_LABEL, PACE_LABEL, STYLE_LABELS } from "@trippr/rules";
import { planSchema, type Plan, type Planner, type PlannerInput, type PlannerTools } from "./types";

/**
 * Trip setup with Claude: a small agent that reads the group's quiz, looks things up with Trippr's own data (city
 * search, the best-known cities of a country, what a day costs there, neighbourhoods Trippr already knows, how long
 * and how much it is between two places) and answers with a plan: cities with nights, where to stay, ideas and
 * tips. It runs on Google Cloud Vertex AI (the API's service account, no key), or on the Anthropic API with a key.
 * The dates are worked out afterwards by rules (fitRoute), so a must-do can't land on the wrong day.
 */

export interface PlannerTurn {
  content: Anthropic.Beta.BetaContentBlock[];
  stopReason: Anthropic.Beta.BetaStopReason | null;
}

export interface PlannerRequest {
  system: string;
  tools: Anthropic.Beta.BetaTool[];
  messages: Anthropic.Beta.BetaMessageParam[];
  toolChoice: "auto" | "none";
  outputSchema: Record<string, unknown>;
}

/** One model request. Tests swap this for a scripted fake; the tools and the loop still run for real. */
export interface PlannerModel {
  provider: "vertex" | "anthropic";
  name: string;
  turn(request: PlannerRequest, signal: AbortSignal): Promise<PlannerTurn>;
}

function requestBody(model: string, request: PlannerRequest) {
  return {
    model,
    max_tokens: 16000,
    thinking: { type: "adaptive" as const },
    output_config: { effort: "medium" as const, format: { type: "json_schema" as const, schema: request.outputSchema } },
    system: [{ type: "text" as const, text: request.system, cache_control: { type: "ephemeral" as const } }],
    tools: request.tools,
    tool_choice: { type: request.toolChoice },
    messages: request.messages,
  };
}

/** Claude on Vertex AI. Credentials are Google's Application Default Credentials (the Cloud Run service account). */
export function createVertexPlannerModel(options: { projectId: string; region: string; model: string }): PlannerModel {
  const client = new AnthropicVertex({ projectId: options.projectId, region: options.region, timeout: 120_000, maxRetries: 2 });
  return {
    provider: "vertex",
    name: options.model,
    async turn(request, signal) {
      const message = await client.beta.messages.create(requestBody(options.model, request), { signal });
      return { content: message.content, stopReason: message.stop_reason };
    },
  };
}

/** Claude through the Anthropic API, with the server-side fallback for a declined request. */
export function createAnthropicPlannerModel(options: { apiKey: string; model: string }): PlannerModel {
  const client = new Anthropic({ apiKey: options.apiKey, timeout: 120_000, maxRetries: 2 });
  return {
    provider: "anthropic",
    name: options.model,
    async turn(request, signal) {
      const message = await client.beta.messages.create(
        { ...requestBody(options.model, request), betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" },
        { signal },
      );
      return { content: message.content, stopReason: message.stop_reason };
    },
  };
}

const TOOLS: Anthropic.Beta.BetaTool[] = [
  {
    name: "search_places",
    description:
      "Find cities and towns Trippr knows by name, airport code or country name. Returns each place's three-letter city code, which every other tool and the final plan use. Search before using a city you haven't seen a code for.",
    strict: true,
    input_schema: {
      type: "object",
      properties: { query: { type: "string", description: "A place name, code or country, e.g. 'Kyoto' or 'Vietnam'." } },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "cities_in_country",
    description:
      "The best-known cities of one country, biggest and best-covered first, with how many ideas Trippr has there. Use it when the group named a country rather than cities.",
    strict: true,
    input_schema: {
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
      "For up to 12 city codes: country, what one person's day costs there at the group's comfort level (CAD, stay + food + activities + getting around), whether it has an airport and trains, how many ideas Trippr has, and neighbourhoods Trippr already suggests staying in. Use it to check budget fit and to choose stays.",
    strict: true,
    input_schema: {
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
    strict: true,
    input_schema: {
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

const SYSTEM = `You set up a new group trip in Trippr, a trip planner for friends travelling together. The group has just answered a short quiz. Your plan becomes their first route, the neighbourhoods they'll vote on for where to stay, and the ideas they'll swipe on, so it should feel like a thoughtful friend who knows these places drafted it.

How to work:
- Use the tools to look things up. Every city in your plan must use a three-letter city code that a tool returned; never guess a code.
- Choose cities that fit the dates, the pace and the interests. The nights you give each city are a preference; Trippr's date rules fit them to the exact dates afterwards and place every must-do on its day, so include must-do cities in the order that makes geographic sense but don't do date arithmetic.
- Order cities so the trip flows from the home city without backtracking. Prefer trains where travel_between shows they're sensible.
- If the group set a budget, check it: roughly, nights × dailyPerPersonCad plus flights. If it's tight, choose cheaper places, fewer flights or fewer cities, and say so plainly in the summary. If the budget is flexible or unknown, plan for the comfort level they chose.
- Stays: one or two real, well-known neighbourhoods per city that suit the group (prefer the ones city_details lists when they fit), each with a one-sentence reason tied to their interests, comfort level or the route (near the station they arrive at, quiet, nightlife).
- Ideas: three to five specific, real places or experiences per city that match their interests: named places, not generic categories ("Fushimi Inari at sunrise", not "visit a shrine"). Tags are one or two short lowercase words from their interests.
- Tips: two to five short, practical points this route needs (visas or entry rules, rail passes, the season, booking ahead). No filler.
- The summary is two to four plain sentences to the group about the shape of the trip and any trade-off you made. No marketing language.
- Keep tool use focused: a handful of calls is usually enough. Then answer with the JSON plan.`;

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
    },
    null,
    2,
  );
}

const MAX_ROUNDS = 10;

export function createClaudePlanner(model: PlannerModel): Planner {
  return {
    kind: model.provider,
    model: model.name,
    async plan(input: PlannerInput, tools: PlannerTools, progress, signal): Promise<Plan> {
      const messages: Anthropic.Beta.BetaMessageParam[] = [
        { role: "user", content: `Here is the group's quiz. Plan their trip.\n\n${brief(input)}` },
      ];
      for (let round = 0; round < MAX_ROUNDS; round++) {
        const turn = await model.turn(
          { system: SYSTEM, tools: TOOLS, messages, toolChoice: round === MAX_ROUNDS - 1 ? "none" : "auto", outputSchema: OUTPUT_SCHEMA },
          signal,
        );
        if (turn.stopReason === "refusal") throw new Error("The model declined to plan this trip");
        if (turn.stopReason === "max_tokens") throw new Error("The plan was cut off");
        messages.push({ role: "assistant", content: turn.content });
        const calls = turn.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
        if (turn.stopReason === "tool_use" && calls.length) {
          const results = await Promise.all(calls.map((call) => runTool(call, tools, progress)));
          messages.push({ role: "user", content: results });
          continue;
        }
        const text = turn.content
          .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
          .map((b) => b.text)
          .join("");
        let json: unknown;
        try {
          json = JSON.parse(text);
        } catch {
          throw new Error("The plan wasn't valid JSON");
        }
        const parsed = planSchema.safeParse(json);
        if (!parsed.success) throw new Error(`The plan didn't match the expected shape: ${parsed.error.issues[0]?.message ?? "unknown"}`);
        return parsed.data;
      }
      throw new Error("The planner used too many steps");
    },
  };
}

async function runTool(call: Anthropic.Beta.BetaToolUseBlock, tools: PlannerTools, progress: (detail: string) => void): Promise<Anthropic.Beta.BetaToolResultBlockParam> {
  const input = (call.input ?? {}) as Record<string, unknown>;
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
        result = (await tools.travel(str("from"), str("to"))) ?? { error: "One of those codes isn't a place Trippr knows. Search for it first." };
        break;
      default:
        return { type: "tool_result", tool_use_id: call.id, content: `There is no tool called ${call.name}.`, is_error: true };
    }
    return { type: "tool_result", tool_use_id: call.id, content: JSON.stringify(result) };
  } catch (error) {
    return { type: "tool_result", tool_use_id: call.id, content: `The lookup failed: ${error instanceof Error ? error.message : String(error)}`, is_error: true };
  }
}
