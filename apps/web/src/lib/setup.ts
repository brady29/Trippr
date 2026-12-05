"use client";

import type { TripSetupResult, TripSetupStatus } from "@trippr/contracts";
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { useAuth } from "./auth";

export const setupKey = (tripId: string) => ["trip-setup", tripId] as const;

export const PLANNER_NAME: Record<TripSetupResult["planner"], string> = {
  vertex: "Claude on Vertex AI",
  anthropic: "Claude",
  rules: "Trippr's built-in rules",
};

/** The trip's setup status; polled while a run is going. */
export function useTripSetup(tripId: string, poll = false) {
  const { status } = useAuth();
  return useQuery({
    queryKey: setupKey(tripId),
    queryFn: () => api<TripSetupStatus>(`/trips/${tripId}/setup`),
    enabled: status === "signedIn" && Boolean(tripId),
    refetchInterval: (q) => (poll || q.state.data?.state === "running" ? 1200 : false),
  });
}

