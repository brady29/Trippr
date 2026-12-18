/**
 * Trip shape: what kind of trip the group is planning, which decides what the app puts first.
 *
 * - tour: several places, moving between them (the route, the legs between cities, comparing routes).
 * - stay: one place for a few nights, such as a resort, a cabin or a city break (getting there, where to stay, the days).
 * - day: out and back the same day, with no night away (getting there, the plan for the day).
 *
 * A stay is a route with one stop and a day trip is one stop with 0 nights, so nothing else is stored differently.
 * A trip made before shapes existed has none and is treated as a tour, which is how the app always behaved.
 */

export const TRIP_SHAPES = ["tour", "stay", "day"] as const;
export type TripShape = (typeof TRIP_SHAPES)[number];

export const TRIP_SHAPE_LABEL: Record<TripShape, { title: string; detail: string }> = {
  tour: { title: "A few places", detail: "Move between cities or regions" },
  stay: { title: "One place", detail: "A resort, a cabin or a city break, a few nights in one spot" },
  day: { title: "A day trip", detail: "Out and back the same day" },
};

/** The trip's shape: the one the group chose, else a tour. */
export function tripShape(trip: { shape?: string | null } | null | undefined): TripShape {
  const s = trip?.shape;
  return s === "stay" || s === "day" ? s : "tour";
}

/** A sensible shape from the dates and how many places the group named, for the quiz to start on. */
export function guessTripShape(input: { startDate?: string | null; latestReturn?: string | null; places: number }): TripShape {
  if (input.startDate && input.latestReturn && input.latestReturn === input.startDate) return "day";
  return input.places === 1 ? "stay" : "tour";
}

/** Whether the trip moves between places, so route tools (comparing routes, paths, reordering stops) matter. */
export const movesBetweenPlaces = (shape: TripShape): boolean => shape === "tour";

/**
 * Whether the group goes home the way it came (often its own car), with no ticket home to find: a day trip, or a
 * stay that kept to one place. A stay that grew more stops, or a tour, goes home from somewhere else.
 */
export const homeTheWayItCame = (shape: TripShape, stops: number): boolean => shape === "day" || (shape === "stay" && stops <= 1);
