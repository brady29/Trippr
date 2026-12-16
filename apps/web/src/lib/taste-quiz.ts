"use client";

import type { MemberTaste, Taste, TasteInput, TastePairs, TasteView } from "@gadaboo/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { useAuth } from "./auth";

/** The taste quiz (spec feature 6): the signed-in person's answers, the "this or that" pairs, and a trip's members. */

export const tasteKeys = {
  mine: ["taste"] as const,
  pairs: ["taste", "pairs"] as const,
  trip: (tripId: string) => ["trips", tripId, "tastes"] as const,
};

export function useMyTaste() {
  const { status, me } = useAuth();
  return useQuery({
    queryKey: tasteKeys.mine,
    queryFn: () => api<TasteView>("/me/taste"),
    enabled: status === "signedIn" && !me?.isDemo,
    staleTime: 5 * 60_000,
  });
}

/** The answers that say something (not "Not now"), or null. */
export function answeredTaste(view: TasteView | undefined): Taste | null {
  return view?.taste && !view.taste.skipped ? view.taste : null;
}

export function useTastePairs(enabled: boolean) {
  return useQuery({ queryKey: tasteKeys.pairs, queryFn: () => api<TastePairs>("/me/taste/pairs"), enabled, staleTime: 10 * 60_000 });
}

export function useSaveTaste() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: TasteInput) => api<TasteView>("/me/taste", { method: "PUT", body }),
    onSuccess: (view) => {
      qc.setQueryData(tasteKeys.mine, view);
      void qc.invalidateQueries({ queryKey: ["trips"], predicate: (q) => q.queryKey[2] === "tastes" });
    },
  });
}

export function useTripTastes(tripId: string) {
  return useQuery({ queryKey: tasteKeys.trip(tripId), queryFn: () => api<MemberTaste[]>(`/trips/${tripId}/tastes`), enabled: Boolean(tripId), staleTime: 5 * 60_000 });
}
