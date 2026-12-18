"use client";

import type {
  Area,
  CreateAreaBody,
  CreateHotelBody,
  Hotel,
  Hub,
  HubKind,
  LegPrivate,
  PatchHotelBody,
} from "@gadaboo/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/components/toast";
import { api } from "./api";
import { useAuth } from "./auth";
import { keys, refreshAfter } from "./query-keys";

const useReady = () => useAuth().status === "signedIn";

export function useHubSearch(q: string, city?: string, kind?: HubKind, enabled = true) {
  const ready = useReady();
  return useQuery({
    queryKey: keys.hubs(q, city, kind),
    queryFn: () => {
      const params = new URLSearchParams({ q, limit: "10" });
      if (city) params.set("city", city);
      if (kind) params.set("kind", kind);
      return api<Hub[]>(`/hubs?${params}`);
    },
    enabled: ready && enabled,
    staleTime: 10 * 60_000,
  });
}

export function useAreas(tripId: string, city: string, enabled = true) {
  const ready = useReady();
  return useQuery({
    queryKey: keys.areas(tripId, city),
    queryFn: () => api<Area[]>(`/cities/${city}/areas?tripId=${encodeURIComponent(tripId)}`),
    enabled: ready && enabled,
  });
}

export function useHotels(tripId: string, city: string, enabled = true) {
  const ready = useReady();
  return useQuery({
    queryKey: keys.hotels(tripId, city),
    queryFn: () => api<Hotel[]>(`/trips/${tripId}/hotels?city=${city}`),
    enabled: ready && enabled,
  });
}

export function useLegPrivate(legId: string, enabled: boolean) {
  const ready = useReady();
  return useQuery({
    queryKey: keys.legPrivate(legId),
    queryFn: () => api<LegPrivate>(`/legs/${legId}/private`),
    enabled: ready && enabled,
  });
}

export function useCreateArea() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateAreaBody) => api<Area>("/areas", { method: "POST", body }),
    onSuccess: () => refreshAfter(qc, { kind: "stayOptions" }),
  });
}

export function useCreateHotel() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateHotelBody) => api<Hotel>("/hotels", { method: "POST", body }),
    onSuccess: () => refreshAfter(qc, { kind: "stayOptions" }),
  });
}

export function useUpdateHotel() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: PatchHotelBody }) => api<Hotel>(`/hotels/${id}`, { method: "PATCH", body }),
    onSuccess: () => refreshAfter(qc, { kind: "stayOptions" }),
  });
}

export function useDeleteHotel() {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/hotels/${id}`, { method: "DELETE" }),
    onSuccess: () => refreshAfter(qc, { kind: "stayOptions" }),
    onError: (e) => toast(e instanceof Error ? e.message : "I couldn't delete that hotel. Try again.", "error"),
  });
}

export function useVoteOn(kind: "hotels" | "areas") {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, value }: { id: string; value: -1 | 0 | 1 }) => api(`/${kind}/${id}/vote`, { method: "PUT", body: { value } }),
    onSettled: () => refreshAfter(qc, { kind: "stayVote", on: kind }),
  });
}

/**
 * Default UTC offsets for May–June 2027, by city code, for the leg time
 * fields. Editable in the form; they only pre-fill the offset.
 */
const OFFSETS: Record<string, string> = {
  TYO: "+09:00", OSA: "+09:00", UKY: "+09:00", HIJ: "+09:00", SPK: "+09:00", FUK: "+09:00",
  SEL: "+09:00", PUS: "+09:00",
  BJS: "+08:00", SIA: "+08:00", CKG: "+08:00", CTU: "+08:00", CAN: "+08:00", SZX: "+08:00", SHA: "+08:00",
  KWL: "+08:00", DYG: "+08:00", HGH: "+08:00", HKG: "+08:00", MFM: "+08:00", TPE: "+08:00",
  KUL: "+08:00", SIN: "+08:00", MNL: "+08:00", ENI: "+08:00", DPS: "+08:00", LBJ: "+08:00", KOM: "+08:00",
  HAN: "+07:00", VDO: "+07:00", DAD: "+07:00", SGN: "+07:00", BKK: "+07:00", CNX: "+07:00", HKT: "+07:00",
  REP: "+07:00", PNH: "+07:00", LPQ: "+07:00", VTE: "+07:00", JKT: "+07:00", JOG: "+07:00",
  YTO: "-04:00",
};
/** Only a last resort now: the form works the offset out from the city's own time zone and the date. */
export const defaultOffset = (cityCode?: string) => (cityCode && OFFSETS[cityCode]) || "+00:00";

// The date-and-time helpers are plain functions in leg-time.ts, so pages and tests can use them without the hooks here.
export { deviceZone, formatLegTime, joinDateTime, offsetForZone, splitDateTime, UTC_OFFSETS } from "./leg-time";
