"use client";

import type {
  ActivityFacets,
  ActivityPage,
  ActivityPageQuery,
  City,
  Comment,
  CompareResult,
  CreateActivityBody,
  CreateRouteBody,
  LibraryActivity,
  PatchActivityBody,
  PathResult,
  PlaceBody,
  PlaceLookupResult,
  SearchRequest,
  SearchResponse,
  SuggestionsRequest,
  SuggestionsResponse,
  RouteView,
  StopLibrary,
  TripDetail,
  TripListItem,
  ClimateResponse,
} from "@gadaboo/contracts";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type Query, type QueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { api } from "./api";
import { useToast } from "@/components/toast";
import { useAuth } from "./auth";
import { keys, refreshAfter } from "./query-keys";
import { routeHref } from "./routes";

/** Queries wait for sign-in so they never fire without a token. */
const useReady = () => useAuth().status === "signedIn";

export { keys };

/**
 * The trip's routes this device knows of: from the trip's details, and from any cached route that says it belongs to
 * the trip (its details may never have loaded here).
 */
export function tripRouteIds(qc: QueryClient, tripId: string): Set<string> {
  const ids = new Set(qc.getQueryData<TripDetail>(keys.trip(tripId))?.routes.map((r) => r.id) ?? []);
  for (const q of qc.getQueryCache().findAll({ queryKey: keys.all.routes })) {
    const view = q.state.data as RouteView | undefined;
    if (view?.route?.tripId === tripId) ids.add(view.route.id);
  }
  return ids;
}

/**
 * Forgets everything this device has cached about a trip that is gone (deleted, or you were taken off it): the trip,
 * its routes, every answer keyed by either, and the comments on ideas only those answers show (comments are kept by
 * idea alone; a place another trip also holds keeps its comments), so none of it lingers in the offline copy. Call it
 * once nothing on screen is showing the trip, or the open page would only ask for it again.
 */
export function forgetTrip(qc: QueryClient, tripId: string) {
  const cache = qc.getQueryCache();
  // Answers keyed by the trip or one of its routes: an id is always a whole part of a key, never inside free text.
  const ids = new Set<unknown>([tripId, ...tripRouteIds(qc, tripId)]);
  const doomed = new Set(cache.findAll({ predicate: (q) => q.queryKey.some((part) => ids.has(part)) }));
  // Comments on the ideas those answers show; a place the rest of the cache also shows (another trip holds it)
  // keeps its comments. The rest of the cache is only read when there are such comments at all.
  const text = (list: Iterable<Query>) => [...list].map((q) => JSON.stringify(q.state.data ?? null)).join("\n");
  const shown = text(doomed);
  const candidates = cache.findAll({
    queryKey: keys.all.comments,
    predicate: (q) => typeof q.queryKey[1] === "string" && shown.includes(JSON.stringify(q.queryKey[1])),
  });
  const elsewhere = candidates.length ? text(cache.findAll({ predicate: (q) => !doomed.has(q) && q.queryKey[0] !== keys.all.comments[0] })) : "";
  const comments = candidates.filter((q) => !elsewhere.includes(JSON.stringify(q.queryKey[1])));
  qc.setQueryData<TripListItem[]>(keys.trips, (list) => list?.filter((t) => t.id !== tripId));
  for (const q of [...doomed, ...comments]) cache.remove(q);
}

export const useTrips = () => {
  const ready = useReady();
  return useQuery({ queryKey: keys.trips, queryFn: () => api<TripListItem[]>("/trips"), enabled: ready });
};

export const useTrip = (id: string) => {
  const ready = useReady();
  return useQuery({ queryKey: keys.trip(id), queryFn: () => api<TripDetail>(`/trips/${id}`), enabled: ready && Boolean(id) });
};

export const useRoute = (id: string) => {
  const ready = useReady();
  return useQuery({ queryKey: keys.route(id), queryFn: () => api<RouteView>(`/routes/${id}`), enabled: ready && Boolean(id) });
};

/** The cities an answer is still waiting on: the API names them; an older API just leaves them out. */
export const climatePending = (data: ClimateResponse | undefined, codes: readonly string[]): string[] =>
  !data ? [] : (data.pending ?? codes.filter((c) => !data.items[c])).filter((c) => !data.items[c]);

/**
 * Fill the gaps in what we have: ask only for the cities still missing and merge the answer in. Asking for the
 * whole list again would hit the same address, which the browser may hold for a day with the gaps in it.
 */
export async function fetchClimate(
  codes: readonly string[],
  previous: ClimateResponse | undefined,
  ask: (codes: readonly string[]) => Promise<ClimateResponse>,
): Promise<ClimateResponse> {
  if (!previous) return ask(codes);
  const want = codes.filter((c) => !previous.items[c]);
  if (!want.length) return previous;
  const next = await ask(want);
  const items = { ...previous.items, ...next.items };
  return { source: next.source, items, ...(next.pending ? { pending: next.pending.filter((c) => !items[c]) } : {}) };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** What each month is usually like in the cities given (a route's stops). The averages don't change, so a full answer is kept all day. */
export const useClimate = (cityCodes: readonly string[]) => {
  const ready = useReady();
  const qc = useQueryClient();
  const codes = [...new Set(cityCodes)].sort();
  const queryKey = keys.climate(codes.join(","));
  return useQuery({
    queryKey,
    queryFn: () =>
      fetchClimate(codes, qc.getQueryData<ClimateResponse>(queryKey), (list) =>
        api<ClimateResponse>(`/climate?cities=${list.map(encodeURIComponent).join(",")}`),
      ),
    enabled: ready && codes.length > 0,
    // An answer with a city still to come is never "fresh": the next visit asks for the rest.
    staleTime: (q) => (climatePending(q.state.data as ClimateResponse | undefined, codes).length ? 0 : DAY_MS),
    // A city still being looked up arrives on the next ask.
    refetchInterval: (q) => (climatePending(q.state.data, codes).length && q.state.dataUpdateCount < 4 ? 6000 : false),
  });
};

export const useRouteLibrary = (routeId: string, enabled = true) => {
  const ready = useReady();
  return useQuery({
    queryKey: keys.library(routeId),
    queryFn: () => api<StopLibrary[]>(`/routes/${routeId}/library`),
    enabled: ready && Boolean(routeId) && enabled,
  });
};

export const useTripActivities = (tripId: string) => {
  const ready = useReady();
  return useQuery({
    queryKey: keys.tripActivities(tripId),
    queryFn: () => api<LibraryActivity[]>(`/trips/${tripId}/activities`),
    enabled: ready && Boolean(tripId),
  });
};

const queryString = (params: Record<string, string | number | boolean | undefined>) => {
  const search = new URLSearchParams();
  // false means "leave out", except for the indoor filter, where false asks for outdoor places.
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "" && (v !== false || k === "indoor")) search.set(k, String(v));
  const text = search.toString();
  return text ? `?${text}` : "";
};

/** The activity library, filtered and paged 50 at a time; "show more" fetches the next page. */
export const useActivityPages = (tripId: string, filters: ActivityPageQuery) => {
  const ready = useReady();
  return useInfiniteQuery({
    queryKey: keys.activityPage(tripId, filters),
    queryFn: ({ pageParam }) => api<ActivityPage>(`/trips/${tripId}/activities/page${queryString({ ...filters, offset: pageParam })}`),
    initialPageParam: 0,
    getNextPageParam: (last) => last.nextOffset ?? undefined,
    enabled: ready && Boolean(tripId),
  });
};

/**
 * Semantic search (GET /trips/:id/search). Only runs for a non-null request; the answer is kept for a minute so
 * asking the same question again costs nothing. No retries: a 429 must show, not repeat.
 */
export const useSearch = (tripId: string, request: SearchRequest | null) => {
  const ready = useReady();
  return useQuery({
    // Under the activities prefix, so a vote or an edit refreshes the open results.
    queryKey: keys.search(tripId, request),
    queryFn: ({ signal }) => api<SearchResponse>(`/trips/${tripId}/search${queryString({ ...request! })}`, { signal }),
    enabled: ready && Boolean(tripId) && request !== null,
    staleTime: 60_000,
    retry: false,
  });
};

/**
 * "Suggested for this stop" (GET /stops/:id/suggestions): free to call (no hosted model behind it), so it loads when the
 * drawer opens. Under the activities prefix, so a vote, a plan or an edit refreshes it and a place just added leaves the list.
 */
export const useSuggestions = (tripId: string, stopId: string, request: SuggestionsRequest = {}) => {
  const ready = useReady();
  return useQuery({
    queryKey: keys.suggestions(tripId, stopId, request),
    queryFn: ({ signal }) => api<SuggestionsResponse>(`/stops/${stopId}/suggestions${queryString({ ...request })}`, { signal }),
    enabled: ready && Boolean(tripId) && Boolean(stopId),
    staleTime: 30_000,
    retry: false,
  });
};

export const useActivityFacets = (tripId: string) => {
  const ready = useReady();
  return useQuery({
    queryKey: keys.activityFacets(tripId),
    queryFn: () => api<ActivityFacets>(`/trips/${tripId}/activities/facets`),
    enabled: ready && Boolean(tripId),
  });
};

export const useComments = (activityId: string, enabled: boolean) => {
  const ready = useReady();
  return useQuery({
    queryKey: keys.comments(activityId),
    queryFn: () => api<Comment[]>(`/activities/${activityId}/comments`),
    enabled: ready && enabled,
  });
};

export const useCompare = (a: string, b: string) => {
  const ready = useReady();
  return useQuery({
    queryKey: keys.compare(a, b),
    queryFn: () => api<CompareResult>(`/compare?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`),
    enabled: ready && Boolean(a && b && a !== b),
  });
};

export const useCitySearch = (q: string) => {
  const ready = useReady();
  return useQuery({
    queryKey: keys.cities(q),
    queryFn: () => api<City[]>(`/cities?q=${encodeURIComponent(q)}&limit=8`),
    staleTime: 5 * 60_000,
    enabled: ready,
  });
};

export const usePath = (params: { from: string; to: string; by: string; railOnly: boolean } | null) => {
  const ready = useReady();
  return useQuery({
    queryKey: keys.path(params),
    queryFn: () =>
      api<PathResult>(
        `/paths?from=${params!.from}&to=${params!.to}&by=${params!.by}&railOnly=${params!.railOnly ? "true" : "false"}`,
      ),
    enabled: ready && Boolean(params),
  });
};

/** Vote an activity up or down (or clear), updating every list that shows it. */
export function useVote() {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: ({ activityId, value }: { activityId: string; value: -1 | 0 | 1 }) =>
      api<LibraryActivity>(`/activities/${activityId}/vote`, { method: "PUT", body: { value } }),
    onMutate: ({ activityId, value }) => {
      const patch = <T extends { id: string; votes: number; myVote: -1 | 0 | 1 }>(a: T): T =>
        a.id === activityId ? { ...a, votes: a.votes - a.myVote + value, myVote: value } : a;
      qc.setQueriesData<StopLibrary[]>({ queryKey: keys.all.libraries }, (old) =>
        old?.map((l) => ({ ...l, activities: l.activities.map(patch) })),
      );
      // Both the plain list and the paged library (pages of items) hold activities.
      qc.setQueriesData({ queryKey: keys.all.activities }, (old: unknown) => {
        if (Array.isArray(old)) return (old as LibraryActivity[]).map(patch);
        const paged = old as { pages?: ActivityPage[] } | undefined;
        if (paged?.pages) return { ...paged, pages: paged.pages.map((p) => ({ ...p, items: p.items.map(patch) })) };
        return old;
      });
    },
    onError: (error) => {
      refreshAfter(qc, { kind: "ideaTally" });
      toast(error instanceof Error ? error.message : "I couldn't record your vote. Try again.", "error");
    },
    onSettled: () => refreshAfter(qc, { kind: "ideaTally" }),
  });
}

/** Makes a route, empty or a copy of another (`fromRouteId`), and opens it. Callers add their own error message. */
export function useCreateRoute(tripId: string) {
  const qc = useQueryClient();
  const router = useRouter();
  return useMutation({
    mutationFn: (body: CreateRouteBody) => api<RouteView>(`/trips/${tripId}/routes`, { method: "POST", body }),
    onSuccess: (view) => {
      qc.setQueryData(keys.route(view.route.id), view);
      refreshAfter(qc, { kind: "route", tripId, routeId: view.route.id }, { holds: [keys.route(view.route.id)] });
      router.push(routeHref(tripId, view.route.id));
    },
  });
}

export function useCreateActivity() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateActivityBody) => api<LibraryActivity>("/activities", { method: "POST", body }),
    onSuccess: (_idea, body) => refreshAfter(qc, { kind: "idea", tripId: body.tripId }),
  });
}

/** Changes an activity everywhere it appears, so every view of it refetches. */
const invalidateActivityViews = (qc: QueryClient) => refreshAfter(qc, { kind: "idea" });

export function useUpdateActivity() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: PatchActivityBody }) =>
      api<LibraryActivity>(`/activities/${id}`, { method: "PATCH", body }),
    onSuccess: () => invalidateActivityViews(qc),
  });
}

/** "Find on map": look the activity up on OpenStreetMap by name and city. */
export function useLookupPlace() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<PlaceLookupResult>(`/activities/${id}/lookup`, { method: "POST" }),
    onSuccess: () => invalidateActivityViews(qc),
  });
}

/** Put a pin somewhere by hand, from coordinates or a map link, or clear it. */
export function useSetPlace() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: PlaceBody }) => api<LibraryActivity>(`/activities/${id}/place`, { method: "PATCH", body }),
    onSuccess: () => invalidateActivityViews(qc),
  });
}

export function useDeleteActivity() {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/activities/${id}`, { method: "DELETE" }),
    onSuccess: () => invalidateActivityViews(qc),
    onError: (error) => toast(error instanceof Error ? error.message : "I couldn't delete that activity", "error"),
  });
}

/**
 * Post a comment. It shows in the list the moment it is sent (marked pending until the server has it), rather than
 * after a round trip: under the 400ms people notice as waiting. If it fails, it comes back out and the error says so.
 */
export function useAddComment(activityId: string) {
  const qc = useQueryClient();
  const toast = useToast();
  const { me } = useAuth();
  return useMutation({
    mutationFn: (text: string) => api<Comment[]>(`/activities/${activityId}/comments`, { method: "POST", body: { text } }),
    onMutate: async (text) => {
      await qc.cancelQueries({ queryKey: keys.comments(activityId) });
      const previous = qc.getQueryData<Comment[]>(keys.comments(activityId));
      const pending: Comment = {
        id: `pending-${Date.now()}`,
        text,
        at: new Date().toISOString(),
        author: { id: me?.id ?? "", name: me?.name ?? "You" },
      };
      qc.setQueryData<Comment[]>(keys.comments(activityId), [...(previous ?? []), pending]);
      return { previous };
    },
    onError: (error, _text, context) => {
      qc.setQueryData(keys.comments(activityId), context?.previous);
      toast(error instanceof Error ? error.message : "I couldn't post that comment", "error");
    },
    onSuccess: (comments) => {
      qc.setQueryData(keys.comments(activityId), comments);
      // Lists show how many comments an Idea has.
      refreshAfter(qc, { kind: "ideaTally" });
    },
  });
}
