"use client";

import type {
  AdminGuidesView,
  GuideBody,
  GuidePatchBody,
  GuideReviewBody,
  GuideSummary,
  GuideView,
  TripGuidesView,
  WikivoyageCity,
  WriteUpResult,
} from "@gadaboo/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/components/toast";
import { api, ApiError } from "./api";
import { useAuth } from "./auth";
import { useRoute, useTrip } from "./queries";

/** Guides written by people (spec feature 10): member guides, Wikivoyage's own words, and Write it up. */

export const guideKeys = {
  trip: (tripId: string, city?: string) => ["guides", "trip", tripId, city ?? ""] as const,
  one: (id: string) => ["guides", "one", id] as const,
  admin: ["guides", "admin"] as const,
  wikivoyage: (code: string) => ["wikivoyage", code] as const,
};

const errorText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");

/** The trip's guides the caller can see (and public ones for its cities), and whether Write it up is offered. */
export function useTripGuides(tripId: string, city?: string) {
  const ready = useAuth().status === "signedIn";
  return useQuery({
    queryKey: guideKeys.trip(tripId, city),
    queryFn: () => api<TripGuidesView>(`/trips/${tripId}/guides${city ? `?city=${encodeURIComponent(city)}` : ""}`),
    enabled: ready && Boolean(tripId),
    staleTime: 60_000,
  });
}

/** One guide. Works signed out too, for public guides. */
export function useGuide(id: string) {
  const { status } = useAuth();
  return useQuery({ queryKey: guideKeys.one(id), queryFn: () => api<GuideView>(`/guides/${id}`), enabled: Boolean(id) && status !== "loading" });
}

/** A city's See, Eat and Get around from Wikivoyage; null when Gadaboo has none for it. */
export function useWikivoyage(cityCode: string) {
  const ready = useAuth().status === "signedIn";
  return useQuery({
    queryKey: guideKeys.wikivoyage(cityCode),
    queryFn: async () => {
      try {
        return await api<WikivoyageCity>(`/cities/${encodeURIComponent(cityCode)}/wikivoyage`);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
    },
    enabled: ready && Boolean(cityCode),
    staleTime: 24 * 60 * 60 * 1000,
    retry: false,
  });
}

export function useAdminGuides() {
  const ready = useAuth().status === "signedIn";
  return useQuery({ queryKey: guideKeys.admin, queryFn: () => api<AdminGuidesView>("/admin/guides"), enabled: ready, retry: false });
}

export function useGuideActions() {
  const qc = useQueryClient();
  const toast = useToast();
  const onError = (e: unknown) => toast(errorText(e), "error");
  const refresh = () => qc.invalidateQueries({ queryKey: ["guides"] });
  return {
    create: useMutation({
      mutationFn: ({ tripId, body }: { tripId: string; body: GuideBody }) => api<GuideView>(`/trips/${tripId}/guides`, { method: "POST", body }),
      onSuccess: (g) => qc.setQueryData(guideKeys.one(g.id), g),
      onSettled: refresh,
      onError,
    }),
    patch: useMutation({
      mutationFn: ({ id, body }: { id: string; body: GuidePatchBody }) => api<GuideView>(`/guides/${id}`, { method: "PATCH", body }),
      onSuccess: (g) => qc.setQueryData(guideKeys.one(g.id), g),
      onSettled: refresh,
      onError,
    }),
    remove: useMutation({ mutationFn: (id: string) => api<void>(`/guides/${id}`, { method: "DELETE" }), onSettled: refresh, onError }),
    report: useMutation({
      mutationFn: ({ id, reason }: { id: string; reason: string }) => api<{ reported: boolean }>(`/guides/${id}/report`, { method: "POST", body: { reason } }),
      onSuccess: () => toast("Thanks. Gadaboo will take a look."),
      onError,
    }),
    review: useMutation({
      mutationFn: ({ id, body }: { id: string; body: GuideReviewBody }) => api<GuideView>(`/admin/guides/${id}/review`, { method: "POST", body }),
      onSettled: refresh,
      onError,
    }),
    writeUp: useMutation({
      mutationFn: (tripId: string) => api<WriteUpResult>(`/trips/${tripId}/guides/write-up`, { method: "POST" }),
      onSettled: refresh,
      onError,
    }),
  };
}

/** Guides per city code, for the "2 guides" chips on stop cards. */
export function countByCity(guides: readonly GuideSummary[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const g of guides) out.set(g.cityCode, (out.get(g.cityCode) ?? 0) + 1);
  return out;
}

/** "2 guides" */
export const guidesLabel = (n: number) => `${n} guide${n === 1 ? "" : "s"}`;

/** The published guides that mention an idea, the caller's own first. */
export function guidesMentioning(guides: readonly GuideSummary[], activityId: string): GuideSummary[] {
  return guides.filter((g) => g.status === "published" && g.mentions.includes(activityId)).sort((a, b) => Number(b.author.me) - Number(a.author.me));
}

/** "Sam's Chengdu guide", "your Chengdu guide", or "Sam's guide, Two days in Chengdu" when the title doesn't say guide. */
export function guideName(g: Pick<GuideSummary, "title" | "author">): string {
  const who = g.author.me ? "your" : `${g.author.name.split(/\s+/)[0] || "someone"}'s`;
  return /\bguide$/i.test(g.title.trim()) ? `${who} ${g.title.trim()}` : `${who} guide, ${g.title.trim()}`;
}

/** "Mentioned in Sam's Chengdu guide" (and how many more), or null when no guide mentions it. */
export function mentionedInText(guides: readonly GuideSummary[], activityId: string): string | null {
  const found = guidesMentioning(guides, activityId);
  if (!found.length) return null;
  const more = found.length - 1;
  return `Mentioned in ${guideName(found[0]!)}${more ? ` and ${more} more` : ""}`;
}

/** Where a guide opens. */
export const guideHref = (tripId: string, id: string) => `/trips/${tripId}/guides/${id}`;

/** The current route's cities in order, each once: the cities a guide on this trip can be about. */
export function useRouteCities(tripId: string): { code: string; name: string }[] {
  const trip = useTrip(tripId);
  const route = useRoute(trip.data?.routes.find((r) => r.isCurrent)?.id ?? "");
  const seen = new Map<string, string>();
  for (const s of route.data?.stops ?? []) if (!seen.has(s.city.code)) seen.set(s.city.code, s.city.name);
  return [...seen].map(([code, name]) => ({ code, name }));
}
