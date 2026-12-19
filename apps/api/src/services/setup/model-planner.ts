import { INTEREST_LABEL, PACE_LABEL, STYLE_LABELS } from "@gadaboo/rules";
import { z } from "zod/v4";
import { ModelError, tool, ToolError, type Effort, type Model, type Place } from "../../ai";
import { planDraftSchema, type Plan, type Planner, type PlannerInput, type PlannerTools } from "./types";

/**
 * Trip setup with the AI: a small agent that reads the group's quiz, looks things up with Gadaboo's own data (city
 * search, the best-known cities of a country, what a day costs there, neighbourhoods Gadaboo already knows, how long
 * and how much it is between two places), checks real places with map and web grounding, and answers with a plan:
 * cities with nights, where to stay, ideas and tips. The tool loop, the deadline and checking the answer are the
 * Model's; this file is what to ask and how to read the answer. The dates are worked out afterwards by rules
 * (fitRoute), so a must-do can't land on the wrong day.
 */

/** Gadaboo's own lookups, for the model to call. Each says what it is doing on the route step while it runs. */
function plannerTools(tools: PlannerTools) {
  return [
    tool({
      name: "search_places",
      description:
        "Find cities and towns Gadaboo knows by name, airport code or country name. Returns each place's three-letter city code, which every other tool and the final plan use. Search before using a city you haven't seen a code for.",
      input: z.object({ query: z.string().describe("A place name, code or country, e.g. 'Kyoto' or 'Vietnam'.") }),
      label: ({ query }) => `Looking up ${query}`,
      run: ({ query }) => tools.searchPlaces(query),
    }),
    tool({
      name: "cities_in_country",
      description:
        "The best-known cities of one country, biggest and best-covered first, with how many ideas Gadaboo has there. Use it when the group named a country rather than cities.",
      input: z.object({
        country_iso: z.string().describe("Two-letter country code, e.g. JP."),
        limit: z.number().int().describe("How many cities, 1 to 20."),
      }),
      label: ({ country_iso }) => `Looking at cities in ${country_iso.toUpperCase()}`,
      run: ({ country_iso, limit }) => tools.citiesInCountry(country_iso, limit),
    }),
    tool({
      name: "city_details",
      description:
        "For up to 12 city codes: country, what one person's day costs there at the group's comfort level (CAD, stay + food + activities + getting around), whether it has an airport and trains, how many ideas Gadaboo has, and neighbourhoods Gadaboo already suggests staying in. Use it to check budget fit and to choose stays.",
      input: z.object({ city_codes: z.array(z.string()) }),
      label: ({ city_codes }) => `Checking costs and neighbourhoods in ${city_codes.slice(0, 4).join(", ")}${city_codes.length > 4 ? "…" : ""}`,
      run: ({ city_codes }) => tools.cityDetails(city_codes),
    }),
    tool({
      name: "travel_between",
      description:
        "Distance and the best ways between two places, with door-to-door hours and one-way cost per person in CAD (flights already in the group's cabin class). Use 'HOME' as `from` for the group's home city.",
      input: z.object({ from: z.string(), to: z.string() }),
      label: ({ from, to }) => `Working out ${from === "HOME" ? "the flight from home" : from} to ${to}`,
      async run({ from, to }) {
        const found = await tools.travel(from, to);
        if (!found) throw new ToolError("One of those codes isn't a place Gadaboo knows. Search for it first.");
        return found;
      },
    }),
  ];
}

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
- The quiz already carries what city_details says about the cities they picked (cityDetails) and what cities_in_country says about the countries they want (citiesInCountries). Don't look those up again; use the tools for anything else.
- Keep tool use focused: a few calls are usually enough. Then answer with the JSON plan and nothing else.`;

/** What the planner nearly always looks up first, looked up before it starts so it needs fewer rounds. */
export interface LookedUp {
  /** city_details for the picked cities and the must-dos' cities. */
  cityDetails: Awaited<ReturnType<PlannerTools["cityDetails"]>>;
  /** cities_in_country for each country they want, by its code. */
  citiesInCountries: Record<string, Awaited<ReturnType<PlannerTools["citiesInCountry"]>>>;
}

/** Cities per country in the brief: what cities_in_country gives when asked without a reason to want more. */
const COUNTRY_CITIES = 12;

/** The lookups the brief carries: the picked and must-do cities' details, and the wanted countries' best-known cities. */
export async function lookUpFirst(input: PlannerInput, tools: PlannerTools): Promise<LookedUp> {
  const codes = [...new Set([...input.answers.cityCodes, ...input.mustDos.map((m) => m.cityCode)])];
  const isos = [...new Set(input.answers.countries)];
  const [cityDetails, countries] = await Promise.all([
    codes.length ? tools.cityDetails(codes) : Promise.resolve([]),
    Promise.all(isos.map(async (iso) => [iso, await tools.citiesInCountry(iso, COUNTRY_CITIES)] as const)),
  ]);
  return { cityDetails, citiesInCountries: Object.fromEntries(countries) };
}

function brief(input: PlannerInput, lookedUp?: LookedUp): string {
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
      ...(lookedUp?.cityDetails.length ? { cityDetails: lookedUp.cityDetails } : {}),
      ...(lookedUp && Object.keys(lookedUp.citiesInCountries).length
        ? {
            citiesInCountries: Object.fromEntries(
              Object.entries(lookedUp.citiesInCountries).map(([iso, cities]) => [
                iso,
                cities.map((c) => ({ code: c.code, name: c.name, population: c.population, ideas: c.ideas })),
              ]),
            ),
          }
        : {}),
    },
    null,
    2,
  );
}

/**
 * Model requests per plan by default: lookup rounds and the answer (the last one has no tools, so the model answers).
 * The brief already carries the picked cities' details and the named countries' cities, so a few rounds are enough.
 */
export const MAX_ROUNDS = 6;

/** The route step's detail while the planner waits on the model after its lookups. */
export const WRITING_PROGRESS = "Putting the plan together. This can take a minute or two";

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
export function matchPlace(title: string, places: readonly Place[]): Place | null {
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

/** Why the plan failed, in the planner's words (the reason is kept, so the setup can tell a stop from a failure). */
function planFailure(error: unknown): unknown {
  if (!(error instanceof ModelError)) return error;
  const message: Partial<Record<ModelError["reason"], string>> = {
    refused: "The model declined to plan this trip",
    cut_off: "The plan was cut off",
    malformed: "The model's answer was malformed",
    unreadable: error.detail ? `The plan didn't match the expected shape: ${error.detail}` : "The plan wasn't valid JSON",
    empty: "The plan wasn't valid JSON",
    timeout: "The planner took too long",
  };
  return new ModelError(error.reason, { message: message[error.reason] ?? error.message, cause: error });
}

export interface ModelPlannerOptions {
  /** The model's name, reported with the result. */
  name: string;
  /** How hard the model thinks on each round (default low). */
  thinking?: Effort;
  /** Model requests per plan (default MAX_ROUNDS). */
  rounds?: number;
}

/** The AI planner: one Model request with Gadaboo's tools and map and web grounding. */
export function createModelPlanner(model: Model, options: ModelPlannerOptions): Planner {
  return {
    kind: "gemini",
    model: options.name,
    async plan(input: PlannerInput, tools: PlannerTools, progress, limits): Promise<Plan> {
      // The lookups it nearly always makes first (Gadaboo's own data, quick); without them it still plans, with its tools.
      const lookedUp = await lookUpFirst(input, tools).catch(() => undefined);
      let answer;
      try {
        answer = await model.answer({
          purpose: "planner",
          instructions: [SYSTEM],
          input: `Here is the group's quiz. Plan their trip.\n\n${brief(input, lookedUp)}`,
          output: planDraftSchema,
          tools: plannerTools(tools),
          ground: ["maps", "web"],
          // A plan takes several rounds, so each one thinks lightly unless the settings say otherwise.
          effort: options.thinking ?? "low",
          limits: { rounds: options.rounds ?? MAX_ROUNDS, outputTokens: 16000 },
          ...(limits.deadline !== undefined ? { deadline: limits.deadline } : {}),
          ...(limits.signal ? { signal: limits.signal } : {}),
          on(event) {
            if (event.type === "tool") progress(event.label);
            // The next request can sit quietly for a minute or more (often the one that writes the plan), so the
            // step says what it is waiting on rather than still naming the last lookup.
            else if (event.type === "request" && event.round > 0) progress(WRITING_PROGRESS);
          },
        });
      } catch (error) {
        throw planFailure(error);
      }
      // Ideas Google Maps knows get its link, so the group can see the place before they vote.
      const { places, value } = answer;
      if (places.length) progress("Linking ideas to Google Maps");
      return { ...value, ideas: value.ideas.map((idea) => ({ ...idea, mapsUrl: matchPlace(idea.title, places)?.url ?? null })) };
    },
  };
}
