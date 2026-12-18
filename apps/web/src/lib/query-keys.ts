import type { ActivityPageQuery, SearchRequest, SuggestionsRequest } from "@gadaboo/contracts";

/**
 * The keys the shared queries are cached under. On their own here, with nothing else imported, so the code that
 * decides what is saved on the device (persist.ts) and its tests can use the real shapes.
 */
export const keys = {
  trips: ["trips"] as const,
  trip: (id: string) => ["trip", id] as const,
  route: (id: string) => ["route", id] as const,
  library: (routeId: string) => ["library", routeId] as const,
  tripActivities: (tripId: string) => ["trip-activities", tripId] as const,
  // Under the same prefix, so every change that refreshes the activity lists refreshes these too.
  activityPage: (tripId: string, filters: ActivityPageQuery) => ["trip-activities", tripId, "page", filters] as const,
  activityFacets: (tripId: string) => ["trip-activities", tripId, "facets"] as const,
  // Also under the activities prefix, so a vote, a plan or an edit refreshes the open results. Their third part is
  // what persist.ts goes by to keep them off the device.
  search: (tripId: string, request: SearchRequest | null) => ["trip-activities", tripId, "search", request] as const,
  suggestions: (tripId: string, stopId: string, request: SuggestionsRequest) =>
    ["trip-activities", tripId, "suggestions", stopId, request] as const,
  comments: (activityId: string) => ["comments", activityId] as const,
  compare: (a: string, b: string) => ["compare", a, b] as const,
  cities: (q: string) => ["cities", q] as const,
  path: (params: { from: string; to: string; by: string; railOnly: boolean } | null) => ["path", params] as const,
};
