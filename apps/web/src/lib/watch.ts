"use client";

import type { WatchBody, WatchState } from "@gadaboo/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { useAuth } from "./auth";
import { flightKeys } from "./flights";

/** What a watch is on: a flight leg, or an area's typical stay price. */
export type WatchKind = "legs" | "areas";

export const watchKeys = {
  one: (kind: WatchKind, id: string) => ["watch", kind, id] as const,
};

export function useWatch(kind: WatchKind, id: string, enabled = true) {
  const ready = useAuth().status === "signedIn";
  return useQuery({
    queryKey: watchKeys.one(kind, id),
    queryFn: () => api<WatchState>(`/${kind}/${id}/watch`),
    enabled: ready && enabled,
    staleTime: 60_000,
  });
}

/** Start, change or stop a watch. The trip's flight lines are refreshed too, since they show who watches. */
export function useChangeWatch(kind: WatchKind, id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (change: { on: true; body: WatchBody } | { on: false }) =>
      api<WatchState>(`/${kind}/${id}/watch`, change.on ? { method: "PUT", body: change.body } : { method: "DELETE" }),
    onSuccess: (data) => {
      qc.setQueryData(watchKeys.one(kind, id), data);
      if (kind === "legs") void qc.invalidateQueries({ queryKey: flightKeys.trips });
    },
  });
}

const money = (n: number) => `$${Math.round(n).toLocaleString("en-CA")}`;

/** "Tell me if it drops 15% or reaches $900": what a watch is waiting for, in a line. */
export function watchSummary(watch: { thresholdPct: number; targetCad: number | null; baselineCad: number | null }, unit = ""): string {
  const per = unit ? ` ${unit}` : "";
  const drop = watch.baselineCad != null ? `drops ${watch.thresholdPct}% below ${money(watch.baselineCad)}${per}` : `drops ${watch.thresholdPct}% from the first price found`;
  return watch.targetCad != null ? `You'll hear if it ${drop}, or reaches ${money(watch.targetCad)}${per}.` : `You'll hear if it ${drop}.`;
}

/** The other people watching, by first name: "Sam and Rae also watch this." Empty when nobody else does. */
export function othersWatching(watchers: { name: string; mine: boolean }[]): string {
  const names = watchers.filter((w) => !w.mine).map((w) => w.name.split(" ")[0] || w.name);
  if (!names.length) return "";
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  const mineToo = watchers.some((w) => w.mine);
  return `${list} ${mineToo ? "also " : ""}watch${names.length === 1 ? "es" : ""} this.`;
}
