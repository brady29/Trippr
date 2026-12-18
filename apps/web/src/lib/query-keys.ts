import type { ActivityPageQuery, ExploreQuery, GraphScope, HubKind, SearchRequest, SuggestionsRequest } from "@gadaboo/contracts";
import type { QueryClient } from "@tanstack/react-query";
import type { BookTarget } from "./booking";
import type { WatchKind } from "./watch";

/**
 * Where every cached answer lives, and which of them go stale when something changes.
 *
 * Two things are owned here and nowhere else:
 *  - `keys`: the key each query is cached under. No call site spells a key out by hand.
 *  - `staleAfter(change)`: for one kind of change to a Trip or a Route, the cached answers that are now out of date.
 *    Your own writes, live changes from other Members, the Assistant, the Inbox and Trip setup all ask it, so the
 *    same change refreshes the same things whoever made it.
 *
 * Only types are imported, so the code that decides what is saved on the device (persist.ts) and the tests can use
 * the real shapes without loading the app.
 */

export type QueryKey = readonly unknown[];

/** Ideas are kept under one prefix per Trip, so one refresh reaches every list, page and open result. */
const ACTIVITIES = "trip-activities";

export const keys = {
  // ---- the account ----
  authConfig: ["auth-config"] as const,
  /** My trips (the list). Nothing else is kept under this prefix: refreshing the list refetches only the list. */
  trips: ["trips"] as const,
  saved: ["saved"] as const,
  myInbox: ["my-inbox"] as const,
  notifications: ["notifications"] as const,
  pushKey: ["push-key"] as const,
  fx: ["fx"] as const,
  username: (name: string) => ["username", name] as const,
  invite: (token: string) => ["invite", token] as const,
  file: (fileId: string) => ["file", fileId] as const,
  taste: {
    mine: ["taste"] as const,
    pairs: ["taste", "pairs"] as const,
    /**
     * Each Member's taste on a Trip. Not under `trips`: it used to be ["trips", id, "tastes"], so every refresh of
     * the list of trips refetched it too.
     */
    trip: (tripId: string) => ["trip-tastes", tripId] as const,
  },

  // ---- a Trip ----
  trip: (id: string) => ["trip", id] as const,
  tripSetup: (tripId: string) => ["trip-setup", tripId] as const,
  tripActivities: (tripId: string) => [ACTIVITIES, tripId] as const,
  // Under the same prefix, so every change that refreshes the activity lists refreshes these too.
  activityPage: (tripId: string, filters: ActivityPageQuery) => [ACTIVITIES, tripId, "page", filters] as const,
  activityFacets: (tripId: string) => [ACTIVITIES, tripId, "facets"] as const,
  // Also under the activities prefix, so a vote, a plan or an edit refreshes the open results. Their third part is
  // what persist.ts goes by to keep them off the device.
  search: (tripId: string, request: SearchRequest | null) => [ACTIVITIES, tripId, "search", request] as const,
  suggestions: (tripId: string, stopId: string, request: SuggestionsRequest) => [ACTIVITIES, tripId, "suggestions", stopId, request] as const,
  /** Catalogue places that are not the Trip's Ideas yet: a vote makes one an Idea, so it sits with them. */
  explore: (tripId: string, request: ExploreQuery | null) => [ACTIVITIES, tripId, "explore", request] as const,
  /** Everyone's votes by tag, for the group's taste: it moves with every vote. */
  tasteVotes: (tripId: string) => [ACTIVITIES, tripId, "taste-votes"] as const,
  comments: (activityId: string) => ["comments", activityId] as const,
  media: (tripId: string, activityId: string) => ["media", tripId, activityId] as const,
  graph: (tripId: string, scope: GraphScope, routeId: string | null, city: string | null) => ["graph", tripId, scope, routeId, city] as const,
  /** What is booked and what is left to book, for one Route or (null) the Current route. */
  bookings: (tripId: string, routeId: string | null) => ["bookings", tripId, routeId ?? "current"] as const,
  /** Bookings made through Gadaboo. */
  bookingRecords: (tripId: string) => ["booking-records", tripId] as const,
  bookingOffers: (target: BookTarget, people: number) =>
    target.kind === "activity"
      ? (["booking-offers", "activity", target.activityId, target.date ?? "", people] as const)
      : (["booking-offers", "stay", target.stopId, target.hotelId, people] as const),
  areas: (tripId: string, city: string) => ["areas", tripId, city] as const,
  hotels: (tripId: string, city: string) => ["hotels", tripId, city] as const,
  inbox: (tripId: string) => ["inbox", tripId] as const,
  inboxMessage: (tripId: string, messageId: string) => ["inbox-message", tripId, messageId] as const,
  instagram: (tripId: string) => ["instagram", tripId] as const,
  telegram: (tripId: string) => ["telegram", tripId] as const,
  expenses: (tripId: string) => ["expenses", tripId] as const,
  todos: (tripId: string) => ["todos", tripId] as const,
  chat: (tripId: string) => ["chat", tripId] as const,
  chatUnread: (tripId: string) => ["chat-unread", tripId] as const,
  /** My conversation with the Assistant on a Trip. */
  assistantThread: (tripId: string) => ["assistant", tripId] as const,
  /** The Trip's history of Member actions made through the Assistant. */
  changeSets: (tripId: string) => ["changesets", tripId] as const,
  reminders: (tripId: string) => ["reminders", tripId] as const,
  calendarFeed: (tripId: string) => ["calendar-feed", tripId] as const,
  flightPrices: {
    /** Every trip's flight lines (a prefix, for refreshing them all). */
    trips: ["flight-prices", "trip"] as const,
    trip: (tripId: string) => ["flight-prices", "trip", tripId] as const,
    leg: (legId: string) => ["flight-prices", "leg", legId] as const,
  },
  guides: {
    trip: (tripId: string, city?: string) => ["guides", "trip", tripId, city ?? ""] as const,
    one: (id: string) => ["guides", "one", id] as const,
    admin: ["guides", "admin"] as const,
    wikivoyage: (code: string) => ["wikivoyage", code] as const,
    placeSearch: (tripId: string, cityCode: string, q: string | null) => ["guide-place-search", tripId, cityCode, q] as const,
  },
  stay: {
    area: (areaId: string) => ["stay", "area", areaId] as const,
    suggestions: (areaId: string) => ["stay", "suggestions", areaId] as const,
    cells: (tripId: string, bbox: string) => ["stay", "cells", tripId, bbox] as const,
  },

  // ---- a Route ----
  route: (id: string) => ["route", id] as const,
  library: (routeId: string) => ["library", routeId] as const,
  routeShare: (routeId: string) => ["route-share", routeId] as const,
  compare: (a: string, b: string) => ["compare", a, b] as const,
  legPrivate: (legId: string) => ["leg-private", legId] as const,
  watch: (kind: WatchKind, id: string) => ["watch", kind, id] as const,

  // ---- look-ups that belong to no Trip ----
  cities: (q: string) => ["cities", q] as const,
  countries: (q: string) => ["countries", q] as const,
  climate: (codes: string) => ["climate", codes] as const,
  hubs: (q: string, city?: string, kind?: HubKind) => ["hubs", q, city ?? "", kind ?? ""] as const,
  /** The Hubs to fly or ride home from, when the way home is filled in for you. */
  returnHomeHubs: (city: string, kind: string | undefined) => ["hubs", "return-home", city, kind] as const,
  path: (params: { from: string; to: string; by: string; railOnly: boolean } | null) => ["path", params] as const,
  /** Ways to travel between two cities: from, to, then whatever else the asker's answer depends on. */
  travelOptions: (...parts: readonly unknown[]) => ["travel-options", ...parts] as const,

  /**
   * Prefixes: every answer of one kind, whichever Trip or Route it is for. A Route's answers are keyed by the Route
   * alone, and an Idea can be in several Trips, so a change that may reach more than one of them sweeps the kind.
   */
  all: {
    routes: ["route"] as const,
    libraries: ["library"] as const,
    activities: [ACTIVITIES] as const,
    comments: ["comments"] as const,
    compares: ["compare"] as const,
    bookings: ["bookings"] as const,
    hotels: ["hotels"] as const,
    areas: ["areas"] as const,
    graphs: ["graph"] as const,
    expenses: ["expenses"] as const,
    guides: ["guides"] as const,
    tripTastes: ["trip-tastes"] as const,
    paths: ["path"] as const,
    cities: ["cities"] as const,
    invites: ["invite"] as const,
    travelOptions: ["travel-options"] as const,
  },
};

/**
 * One kind of change to a Trip or a Route. Named for what happened, not for who did it or which keys it touches.
 */
export type Change =
  /** The list of my Trips: one made, copied, joined, left or deleted. */
  | { kind: "tripList" }
  /** The Trip's settings (PATCH /trips/:id): travellers, home city, Comfort style, Budget target, name, archived. */
  | { kind: "trip"; tripId: string }
  /** Who is on the Trip, or a Member's role. */
  | { kind: "members"; tripId: string }
  /**
   * A Route edit to the structure: Stops, their order and nights, Legs, Stays, the Route's name or which Route is
   * current, or a new Route. Without `routeId` (the Assistant doesn't say which Route) every cached Route is swept.
   */
  | { kind: "route"; tripId: string; routeId?: string }
  /** A Route edit to the plans: an Idea planned, unplanned or put on a day. */
  | { kind: "plans"; tripId: string; routeId?: string }
  /** An Idea added, edited, pinned or deleted. Without `tripId` only the swept kinds are refreshed. */
  | { kind: "idea"; tripId?: string }
  /** A vote or a comment on an Idea: its tally, on every list that shows it. */
  | { kind: "ideaTally" }
  /** An Area or a hotel added, edited or deleted. */
  | { kind: "stayOptions" }
  /** A vote on an Area or a hotel. */
  | { kind: "stayVote"; on: "areas" | "hotels" }
  /** The Trip's Inbox: something arrived, was dismissed, or its address changed. Nothing was written to the Trip. */
  | { kind: "inbox"; tripId: string }
  /** The Inbox applied something to the Trip (or undid it): a Member action that can touch anything it holds. */
  | { kind: "inboxApplied"; tripId: string }
  /** A Member action made through the Assistant was applied or undone: it too can touch anything the Trip holds. */
  | { kind: "changeSet"; tripId: string }
  /** Only the history of those actions (a live notice that there is a new entry). */
  | { kind: "history"; tripId: string }
  /** A Setup run finished and laid out the Route, with its Areas and Ideas. */
  | { kind: "setup"; tripId: string }
  /** A booking made through Gadaboo settled. */
  | { kind: "booking"; tripId: string }
  /** Expenses; without `tripId` (the offline outbox sends to any Trip) every ledger. */
  | { kind: "expenses"; tripId?: string }
  | { kind: "todos"; tripId: string }
  /** My own taste answers, which show in every Trip I am on. */
  | { kind: "taste" };

/** A Route edit's reach. `ideas` adds the Idea lists, which only plans change. */
function routeKeys(tripId: string, routeId: string | undefined): QueryKey[] {
  return [
    routeId ? keys.route(routeId) : keys.all.routes,
    // Each Stop's Ideas: a Stop added or removed changes the lists, and a plan changes what is marked planned.
    routeId ? keys.library(routeId) : keys.all.libraries,
    // The Trip's details list its Routes with their dates and totals.
    keys.trip(tripId),
    keys.all.compares,
    keys.all.bookings,
    keys.all.graphs,
    // Hotels show whether they are a Stay on the Route.
    keys.all.hotels,
  ];
}

/** Everything a Trip holds that a Member action from the Inbox, the Assistant or Trip setup can write. */
function tripContents(tripId: string): QueryKey[] {
  return [...routeKeys(tripId, undefined), keys.all.activities, keys.all.areas];
}

function table(change: Change): QueryKey[] {
  switch (change.kind) {
    case "tripList":
      return [keys.trips];
    case "trip":
      // Every Route view carries the Trip's settings and an Estimate worked out from them; so does a comparison.
      // The list of trips shows the name and whether it is archived.
      return [keys.trip(change.tripId), keys.trips, keys.all.routes, keys.all.compares];
    case "members":
      // A Route view carries my role. The list shows who is on each Trip.
      return [keys.trip(change.tripId), keys.trips, keys.all.routes, keys.taste.trip(change.tripId)];
    case "route":
      return routeKeys(change.tripId, change.routeId);
    case "plans":
      return [...routeKeys(change.tripId, change.routeId), keys.all.activities];
    case "idea":
      // A planned Idea shows on its Route (title, time, cost, pin), and every Idea is a node on the map's graph.
      return [keys.all.libraries, keys.all.activities, keys.all.routes, keys.all.graphs, ...(change.tripId ? [keys.trip(change.tripId)] : [])];
    case "ideaTally":
      // The lists, and the map's graph, whose nodes carry the tally. Route views show no tally and are on screen
      // almost everywhere, and votes come one per swipe, so they are deliberately left alone.
      return [keys.all.libraries, keys.all.activities, keys.all.graphs];
    case "stayOptions":
      return [keys.all.hotels, keys.all.areas, keys.all.graphs, keys.all.routes];
    case "stayVote":
      // Only its own list, as for an Idea's tally.
      return [change.on === "hotels" ? keys.all.hotels : keys.all.areas];
    case "inbox":
      return [keys.inbox(change.tripId), keys.instagram(change.tripId)];
    case "inboxApplied":
      return [keys.inbox(change.tripId), keys.instagram(change.tripId), ...tripContents(change.tripId)];
    case "changeSet":
      return [...tripContents(change.tripId), keys.changeSets(change.tripId), keys.assistantThread(change.tripId)];
    case "history":
      return [keys.changeSets(change.tripId)];
    case "setup":
      return [...tripContents(change.tripId), keys.trips];
    case "booking":
      return [keys.bookingRecords(change.tripId)];
    case "expenses":
      return [change.tripId ? keys.expenses(change.tripId) : keys.all.expenses];
    case "todos":
      return [keys.todos(change.tripId)];
    case "taste":
      return [keys.all.tripTastes];
  }
}

const same = (a: QueryKey, b: QueryKey) => JSON.stringify(a) === JSON.stringify(b);

export interface StaleOptions {
  /**
   * Answers the caller already holds fresh from the server and has put in the cache itself (a write's own response),
   * so they are not refetched: a refetch could also land on top of the Preview of the next queued Route edit. Only
   * an exact key is held back; a held key under a swept prefix is still swept.
   */
  holds?: readonly QueryKey[];
}

/** The cached answers (as key prefixes, each once) that are out of date after `change`. */
export function staleAfter(change: Change, options: StaleOptions = {}): QueryKey[] {
  const out: QueryKey[] = [];
  for (const key of table(change)) {
    if (out.some((k) => same(k, key)) || options.holds?.some((k) => same(k, key))) continue;
    out.push(key);
  }
  return out;
}

/** Mark everything `change` made stale, so what is on screen refetches now and the rest when it is next shown. */
export function refreshAfter(qc: Pick<QueryClient, "invalidateQueries">, change: Change, options?: StaleOptions): void {
  for (const queryKey of staleAfter(change, options)) void qc.invalidateQueries({ queryKey });
}
