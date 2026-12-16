"use client";

import type { AddSavedResult, ExploreQuery, ExploreResponse, RouteView, SavedResponse } from "@gadaboo/contracts";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useToast } from "@/components/toast";
import { api } from "./api";
import { useAuth } from "./auth";
import { keys } from "./queries";

/**
 * The map's Explore layer and each member's Saved places (docs/mindtrip-features-spec.md, feature 9).
 */

const useReady = () => useAuth().status === "signedIn";

export const savedKey = ["saved"] as const;

/** Anything that changes which places are the trip's ideas: lists, the map's graph and Explore. */
export function refreshTripPlaces(qc: QueryClient, tripId: string) {
  void qc.invalidateQueries({ queryKey: ["library"] });
  void qc.invalidateQueries({ queryKey: ["trip-activities"] });
  void qc.invalidateQueries({ queryKey: ["graph", tripId] });
}

/**
 * Catalogue places in a circle that are not ideas in the trip yet. Under the activities prefix, so a vote anywhere
 * refreshes it (a place someone voted for leaves Explore and joins the trip's ideas). Null asks for nothing.
 */
export function useExplore(tripId: string, request: ExploreQuery | null) {
  const ready = useReady();
  return useQuery({
    queryKey: ["trip-activities", tripId, "explore", request] as const,
    queryFn: ({ signal }) => {
      const q = new URLSearchParams();
      for (const [k, v] of Object.entries(request ?? {})) {
        if (v === undefined || v === null) continue;
        q.set(k, Array.isArray(v) ? v.join(",") : String(v));
      }
      return api<ExploreResponse>(`/trips/${tripId}/explore?${q.toString()}`, { signal });
    },
    enabled: ready && Boolean(tripId) && request !== null,
    staleTime: 60_000,
    placeholderData: (previous) => previous,
  });
}

export function useSaved(enabled = true) {
  const { status, me } = useAuth();
  return useQuery({
    queryKey: savedKey,
    queryFn: () => api<SavedResponse>("/me/saved"),
    enabled: enabled && status === "signedIn" && !me?.isDemo,
    staleTime: 30_000,
  });
}

/** Save or unsave a place, shown at once and put back if the server says no. */
export function useToggleSave() {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: ({ activityId, saved }: { activityId: string; saved: boolean; title?: string }) =>
      api(`/activities/${encodeURIComponent(activityId)}/save`, { method: saved ? "PUT" : "DELETE" }),
    onMutate: async ({ activityId, saved, title }) => {
      await qc.cancelQueries({ queryKey: savedKey });
      const previous = qc.getQueryData<SavedResponse>(savedKey);
      if (previous) {
        const without = previous.places.filter((p) => p.id !== activityId);
        qc.setQueryData<SavedResponse>(savedKey, {
          places: saved
            ? [{ id: activityId, title: title ?? "", cityCode: "", cityName: "", countryIso: null, lat: null, lon: null, tags: [], summary: null, savedAt: new Date().toISOString(), tripIds: [] }, ...without]
            : without,
        });
      }
      return { previous };
    },
    onError: (error, _v, context) => {
      if (context?.previous) qc.setQueryData(savedKey, context.previous);
      toast(error instanceof Error ? error.message : "I couldn't save that. Try again.", "error");
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: savedKey }),
  });
}

/** Add one of your saved places to a trip: an up-vote when the trip has it, else a copy as a new idea. */
export function useAddSaved(tripId: string) {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (activityId: string) => api<AddSavedResult>(`/trips/${encodeURIComponent(tripId)}/saved/${encodeURIComponent(activityId)}`, { method: "POST" }),
    onSuccess: (result) => {
      refreshTripPlaces(qc, tripId);
      void qc.invalidateQueries({ queryKey: savedKey });
      toast(result.outcome === "copied" ? `Added ${result.activity.title} to the trip's ideas` : `${result.activity.title} is one of the trip's ideas now`, "ok");
    },
    onError: (error) => toast(error instanceof Error ? error.message : "I couldn't add that. Try again.", "error"),
  });
}

/** Plan a place at a stop, on one of its days or none, from the map's pin card. */
export function usePlanFromMap(tripId: string, routeId: string) {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: ({ stopId, activityId, day }: { stopId: string; activityId: string; day?: number }) =>
      api<RouteView>(`/stops/${encodeURIComponent(stopId)}/plans/${encodeURIComponent(activityId)}`, { method: "PUT", body: day ? { day } : {} }),
    onSuccess: (view) => {
      qc.setQueryData(keys.route(routeId), view);
      void qc.invalidateQueries({ queryKey: keys.trip(tripId) });
      refreshTripPlaces(qc, tripId);
    },
    onError: (error) => toast(error instanceof Error ? error.message : "I couldn't plan that. Try again.", "error"),
  });
}
