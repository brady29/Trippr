"use client";

import type { MemberTaste, Taste, TasteInput, TastePairs, TasteView } from "@gadaboo/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { useAuth } from "./auth";
import { keys, refreshAfter } from "./query-keys";

/** The taste quiz (spec feature 6): the signed-in person's answers, the "this or that" pairs, and a trip's members. */

export function useMyTaste() {
  const { status, me } = useAuth();
  return useQuery({
    queryKey: keys.taste.mine,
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
  return useQuery({ queryKey: keys.taste.pairs, queryFn: () => api<TastePairs>("/me/taste/pairs"), enabled, staleTime: 10 * 60_000 });
}

export function useSaveTaste() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: TasteInput) => api<TasteView>("/me/taste", { method: "PUT", body }),
    onSuccess: (view) => {
      qc.setQueryData(keys.taste.mine, view);
      refreshAfter(qc, { kind: "taste" });
    },
  });
}

export function useTripTastes(tripId: string) {
  return useQuery({ queryKey: keys.taste.trip(tripId), queryFn: () => api<MemberTaste[]>(`/trips/${tripId}/tastes`), enabled: Boolean(tripId), staleTime: 5 * 60_000 });
}
