import type { BookingsResult, CompareResult, Hotel, LibraryActivity, PathResult, RouteView, SearchResponse } from "@gadaboo/contracts";
import { buildItinerary } from "@gadaboo/rules";
import { z } from "zod/v4";
import { tool, ToolError, type AnyTool } from "../../ai";
import { AppError } from "../../errors";
import { MAX_BROWSER_SEARCHES_PER_ANSWER, type FlightSearcher } from "./flights";
import { nearby, toolJson, trimActivities, trimBookings, trimCompare, trimItinerary, trimPaths, trimRoute, trimSearch, type Seen } from "./helpers";

export interface ToolContext {
  tripId: string;
  /** A GET against this API as the asking member (a Member session's read). */
  read<T>(path: string): Promise<T>;
  seen: Seen;
  currentRouteId: string | null;
  routeIds: string[];
  /** Google Flights, for live fares (a link only when no browser is set up). */
  flights: FlightSearcher;
  signal?: AbortSignal;
}

interface ToolDef<S extends z.ZodType> {
  name: string;
  description: string;
  schema: S;
  label(input: z.output<S>): string;
  /** Throw a ToolError (or an AppError from the API) for a failure the model should read and explain. */
  run(input: z.output<S>, ctx: ToolContext): Promise<unknown>;
}

const define = <S extends z.ZodType>(def: ToolDef<S>) => def;

const routeId = z.string().min(1).max(64).describe("A route id from the snapshot. Defaults to the current route.");
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const code = z.string().regex(/^[A-Za-z]{3}$/, "City codes are three letters, like CKG");

function pickRoute(ctx: ToolContext, wanted: string | undefined): string {
  const id = wanted ?? ctx.currentRouteId;
  if (!id) throw new ToolError("This trip has no routes yet.");
  if (!ctx.routeIds.includes(id)) throw new ToolError(`No route ${id} in this trip. Route ids: ${ctx.routeIds.join(", ")}.`);
  return id;
}

/** Codes in capitals ("YYZ"); city names as the model wrote them ("Toronto"). */
const placeLabel = (place: string) => (/^[A-Za-z]{3}$/.test(place) ? place.toUpperCase() : place);

const round5 = (n: number | null | undefined) => (n == null ? null : Math.round(n * 1e5) / 1e5);

export const TOOLS = [
  define({
    name: "get_route",
    description:
      "One route in full: stops with dates and nights, tickets (legs) with times and status, hotels per stop with coordinates, planned activities with their day, open checks and the budget per person in CAD.",
    schema: z.object({ routeId: routeId.optional() }),
    label: () => "Looking at the route…",
    async run(input, ctx) {
      const view = await ctx.read<RouteView>(`/routes/${encodeURIComponent(pickRoute(ctx, input.routeId))}`);
      const trimmed = trimRoute(view, ctx.seen);
      // Hotel pins, so near() can start from "our hotel".
      const pins = new Map(view.stops.flatMap((s) => s.stays.map((st) => [st.hotel.id, st.hotel] as const)));
      return {
        ...trimmed,
        stops: trimmed.stops.map((s) => ({
          ...s,
          hotels: s.hotels.map((h) => ({ ...h, lat: round5(pins.get(h.hotelId)?.lat), lon: round5(pins.get(h.hotelId)?.lon) })),
        })),
      };
    },
  }),
  define({
    name: "get_itinerary",
    description:
      "The route day by day in local time: where you sleep, travel that day, planned activities with start times and clashes, the day type (travel, full, light, free), and activities planned at a stop but not on a day. Optionally only the days from..to.",
    schema: z.object({ routeId: routeId.optional(), from: date.optional().describe("First day, YYYY-MM-DD"), to: date.optional().describe("Last day, YYYY-MM-DD") }),
    label: () => "Checking the day-by-day plan…",
    async run(input, ctx) {
      const view = await ctx.read<RouteView>(`/routes/${encodeURIComponent(pickRoute(ctx, input.routeId))}`);
      return trimItinerary(buildItinerary(view.stops), { from: input.from, to: input.to }, ctx.seen);
    },
  }),
  define({
    name: "search_activities",
    description:
      "Search the trip's activity ideas (the shared library across all cities). Filter by city code, tags (any of them), words in the title or address, and whether they are planned on the current route. Returns at most 40, most voted first, with coordinates when placed.",
    schema: z.object({
      cityCode: code.optional(),
      tags: z.array(z.string().min(1).max(30)).max(8).optional(),
      text: z.string().max(100).optional(),
      planned: z.boolean().optional().describe("true: only planned on the current route; false: only not planned"),
    }),
    label: (input) => (input.cityCode ? `Searching activity ideas in ${input.cityCode.toUpperCase()}…` : "Searching the activity ideas…"),
    async run(input, ctx) {
      const list = await ctx.read<LibraryActivity[]>(`/trips/${encodeURIComponent(ctx.tripId)}/activities`);
      const result = trimActivities(list, { ...input, cityCode: input.cityCode?.toUpperCase() }, ctx.currentRouteId, ctx.seen);
      const pins = new Map(list.map((a) => [a.id, a]));
      return { ...result, activities: result.activities.map((a) => ({ ...a, lat: round5(pins.get(a.id)?.lat), lon: round5(pins.get(a.id)?.lon) })) };
    },
  }),
  define({
    name: "get_bookings",
    description:
      "What is booked on the current route (tickets and hotels by date, with prices), what is picked but not booked yet, and the stops still missing a booked hotel or transport. Booking references appear only when the asking member is allowed to see them.",
    schema: z.object({}),
    label: () => "Checking what's booked…",
    async run(_input, ctx) {
      return trimBookings(await ctx.read<BookingsResult>(`/trips/${encodeURIComponent(ctx.tripId)}/bookings`), ctx.seen);
    },
  }),
  define({
    name: "find_paths",
    description:
      "Pathfinding over the stored train and flight links between two cities (three-letter city codes). mode 'rail' answers 'is there a train at all?'. Returns the cities passed through, each hop's mode, minutes and cost, and totals. Stored links are approximate; say so.",
    schema: z.object({
      from: code,
      to: code,
      mode: z.enum(["any", "rail"]).optional().describe("rail: only rail links"),
      by: z.enum(["minutes", "hops", "costCad"]).optional().describe("What to minimise; minutes by default"),
    }),
    label: (input) => `Looking for a way from ${input.from.toUpperCase()} to ${input.to.toUpperCase()}…`,
    async run(input, ctx) {
      const params = new URLSearchParams({ from: input.from.toUpperCase(), to: input.to.toUpperCase(), by: input.by ?? "minutes" });
      // The API coerces any value to true, so only send it when wanted.
      if (input.mode === "rail") params.set("railOnly", "true");
      return trimPaths(await ctx.read<PathResult>(`/paths?${params}`), ctx.seen);
    },
  }),
  define({
    name: "near",
    description:
      "Places in this trip within km of a point: activity ideas with a pin, hotels, and the current route's stop cities, nearest first. Get the point from a hotel or activity's lat/lon in another tool result.",
    schema: z.object({
      lat: z.number().min(-90).max(90),
      lon: z.number().min(-180).max(180),
      km: z.number().min(0.1).max(50).describe("Radius in kilometres, up to 50"),
    }),
    label: () => "Looking for places nearby…",
    async run(input, ctx) {
      const trip = encodeURIComponent(ctx.tripId);
      const [activities, hotels, view] = await Promise.all([
        ctx.read<LibraryActivity[]>(`/trips/${trip}/activities`),
        ctx.read<Hotel[]>(`/trips/${trip}/hotels`),
        ctx.currentRouteId ? ctx.read<RouteView>(`/routes/${encodeURIComponent(ctx.currentRouteId)}`) : Promise.resolve(null),
      ]);
      return nearby({ lat: input.lat, lon: input.lon }, input.km, { activities, hotels, stops: view?.stops ?? [] }, ctx.seen);
    },
  }),
  define({
    name: "compare_routes",
    description:
      "Two routes of this trip side by side: shared and unique cities, nights per country, activities planned in one but not the other, and the budget per person.",
    schema: z.object({ a: z.string().min(1).max(64), b: z.string().min(1).max(64) }),
    label: () => "Comparing routes…",
    async run(input, ctx) {
      const a = pickRoute(ctx, input.a);
      const b = pickRoute(ctx, input.b);
      if (a === b) throw new ToolError("Pick two different routes.");
      return trimCompare(await ctx.read<CompareResult>(`/compare?${new URLSearchParams({ a, b })}`), ctx.seen);
    },
  }),
  define({
    name: "semantic_search",
    description:
      "Find places by what they are like, not just by their words: 'quiet viewpoints at sunset', 'cheap ramen near the hotel', 'temples with gardens'. Searches the whole place catalogue and the group's own ideas together, ranked by meaning and name match, in any language. Optional filters: city code, tag (sport, tech, nature, culture, food), category (viewpoint, temple_shrine, ...), and a point with a radius in km (take the point from a hotel or activity's lat/lon). Returns at most 15 places with why each matched, and says in mode whether meaning-based ranking was used or only words. Use search_activities instead to list the group's own ideas by vote.",
    schema: z.object({
      query: z.string().min(1).max(200).describe("What the person is looking for, in their own words"),
      cityCode: code.optional(),
      tag: z.string().min(1).max(24).optional(),
      category: z.string().min(1).max(40).optional(),
      near: z.object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) }).optional(),
      km: z.number().min(0.1).max(50).optional().describe("Radius around near, default 5"),
      limit: z.number().int().min(1).max(15).optional().describe("How many places, default 10"),
    }),
    label: (input) => (input.cityCode ? `Searching for "${input.query.slice(0, 40)}" in ${input.cityCode.toUpperCase()}…` : `Searching for "${input.query.slice(0, 40)}"…`),
    async run(input, ctx) {
      const params = new URLSearchParams({ q: input.query, limit: String(input.limit ?? 10) });
      if (input.cityCode) params.set("city", input.cityCode.toUpperCase());
      if (input.tag) params.set("tag", input.tag);
      if (input.category) params.set("category", input.category);
      if (input.near) {
        params.set("near", `${input.near.lat},${input.near.lon}`);
        if (input.km) params.set("km", String(input.km));
      }
      return trimSearch(await ctx.read<SearchResponse>(`/trips/${encodeURIComponent(ctx.tripId)}/search?${params}`), ctx.currentRouteId, ctx.seen);
    },
  }),
  define({
    name: "search_flights",
    description:
      "Search Google Flights for fares between two airports or cities on given dates (three-letter airport or city codes like YYZ or TYO, or city names). Returns up to 8 flights with price in CAD, airlines, stops, times and duration when the page could be read, and always a Google Flights link to share. For planned flight legs, compare with the snapshot prices the trip already has. Fares are a snapshot, not a booking. Live fares are read for at most " +
      `${MAX_BROWSER_SEARCHES_PER_ANSWER} searches per question, so pick the dates that matter.`,
    schema: z.object({
      from: z.string().trim().min(2).max(60),
      to: z.string().trim().min(2).max(60),
      departDate: date.describe("Departure day, YYYY-MM-DD"),
      returnDate: date.optional().describe("Return day for a round trip; leave out for one way"),
      adults: z.number().int().min(1).max(9).optional().describe("Travellers, default 1"),
      cabin: z.enum(["economy", "premium economy", "business", "first"]).optional(),
      nonstop: z.boolean().optional(),
    }),
    label: (input) => `Searching Google Flights ${placeLabel(input.from)} → ${placeLabel(input.to)}…`,
    async run(input, ctx) {
      if (input.returnDate && input.returnDate < input.departDate) throw new ToolError("returnDate is before departDate.");
      return ctx.flights.search(input, ctx.signal);
    },
  }),
];

export type ToolName = (typeof TOOLS)[number]["name"];

/**
 * What the model reads back from a tool: its result as compact JSON (cut at a size that keeps a question cheap), or
 * the API's own refusal (a 404, a role check) as a message it can explain. Anything else is the Model's "That lookup
 * failed." (and is logged).
 */
export async function toolResult(work: () => Promise<unknown>): Promise<string> {
  try {
    return toolJson(await work());
  } catch (error) {
    if (error instanceof AppError) throw new ToolError(error.message);
    throw error;
  }
}

/**
 * The trip's read-only lookups as the Model's tools, in a fixed order so the cached prefix holds. Each one calls this
 * API as the asking member (so role checks and private-field stripping apply) and records the ids it shows in `seen`.
 * The Model checks the arguments against each schema before anything runs.
 */
export function assistantTools(ctx: ToolContext): AnyTool[] {
  return TOOLS.map((def) => {
    // Each definition's run takes its own schema's output; the union of definitions loses that link.
    const d = def as unknown as ToolDef<z.ZodType>;
    return tool({
      name: d.name,
      description: d.description,
      input: d.schema,
      label: (input) => d.label(input),
      // The Model's signal stops a slow lookup (a Google Flights search) when the member presses Stop or time runs out.
      run: (input, signal) => toolResult(() => d.run(input, { ...ctx, signal })),
    });
  });
}
