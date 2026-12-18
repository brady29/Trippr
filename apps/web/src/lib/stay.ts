"use client";

import type { AreaStay, HotelSuggestionsResponse, StayCellsResponse } from "@gadaboo/contracts";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { useAuth } from "./auth";
import { bboxParam, type Bbox } from "./bbox";
import { keys } from "./query-keys";

const useReady = () => useAuth().status === "signedIn";

/** The Area's stay card (score parts, explanation, snapshot date, coverage note). */
export function useAreaStay(areaId: string, enabled = true) {
  const ready = useReady();
  return useQuery({
    queryKey: keys.stay.area(areaId),
    queryFn: () => api<AreaStay>(`/areas/${areaId}/stay`),
    enabled: ready && enabled,
    staleTime: 5 * 60_000,
  });
}

/** Open-data hotels inside the Area's radius. Fetched only once the list is opened. */
export function useHotelSuggestions(areaId: string, enabled: boolean) {
  const ready = useReady();
  return useQuery({
    queryKey: keys.stay.suggestions(areaId),
    queryFn: () => api<HotelSuggestionsResponse>(`/areas/${areaId}/hotel-suggestions?limit=30`),
    enabled: ready && enabled,
    staleTime: 5 * 60_000,
  });
}

/** The "Stay prices" layer's cells for a viewport. The previous cells stay on screen while the next ones load. */
export function useStayCells(tripId: string, bbox: Bbox | null, enabled: boolean) {
  const ready = useReady();
  const param = bbox ? bboxParam(bbox) : "";
  return useQuery({
    queryKey: keys.stay.cells(tripId, param),
    queryFn: () => api<StayCellsResponse>(`/trips/${tripId}/stay/cells?bbox=${param}&limit=1500`),
    enabled: ready && enabled && Boolean(bbox),
    staleTime: 10 * 60_000,
    placeholderData: keepPreviousData,
  });
}
