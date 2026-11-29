"use client";

import type { MediaItem, MediaResponse } from "@trippr/contracts";
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { useAuth } from "./auth";

/**
 * Photos and clips for activities. Cards ask one at a time; the requests made
 * in the same moment are sent together (up to 20 per call).
 */
const BATCH = 20;
const WAIT_MS = 15;

type Pending = { resolve: (items: MediaItem[]) => void; reject: (e: unknown) => void };
const queues = new Map<string, { ids: Map<string, Pending[]>; timer: ReturnType<typeof setTimeout> | null }>();

async function flush(tripId: string) {
  const q = queues.get(tripId);
  if (!q) return;
  queues.delete(tripId);
  const entries = [...q.ids.entries()];
  for (let i = 0; i < entries.length; i += BATCH) {
    const chunk = entries.slice(i, i + BATCH);
    try {
      const res = await api<MediaResponse>(`/trips/${tripId}/media?ids=${chunk.map(([id]) => encodeURIComponent(id)).join(",")}`);
      for (const [id, waiters] of chunk) for (const w of waiters) w.resolve(res.items[id] ?? []);
    } catch (e) {
      for (const [, waiters] of chunk) for (const w of waiters) w.reject(e);
    }
  }
}

/** One activity's media, sent with the others asked for at the same time. */
export function loadMedia(tripId: string, activityId: string): Promise<MediaItem[]> {
  return new Promise((resolve, reject) => {
    let q = queues.get(tripId);
    if (!q) {
      q = { ids: new Map(), timer: null };
      queues.set(tripId, q);
    }
    q.ids.set(activityId, [...(q.ids.get(activityId) ?? []), { resolve, reject }]);
    if (!q.timer) q.timer = setTimeout(() => void flush(tripId), WAIT_MS);
  });
}

export function useMedia(tripId: string, activityId: string | undefined) {
  const ready = useAuth().status === "signedIn";
  return useQuery({
    queryKey: ["media", tripId, activityId],
    queryFn: () => loadMedia(tripId, activityId!),
    enabled: ready && Boolean(activityId),
    staleTime: 60 * 60 * 1000,
    retry: 1,
  });
}

/** "Photo: Kakidai · CC BY-SA 4.0" */
export function creditLine(item: MediaItem): string {
  const what = item.kind === "image" ? "Photo" : item.kind === "video" ? "Video" : item.provider === "instagram" ? "Post" : "Clip";
  const c = item.credit;
  return [`${what}: ${c.author ?? c.source}`, c.licence, c.author && c.licence ? c.source : null].filter(Boolean).join(" · ");
}

/** Which item to show after a tap: back on the left third, on otherwise; it stops at either end. */
export function stepMedia(index: number, count: number, xRatio: number): number {
  if (count <= 1) return 0;
  return xRatio < 1 / 3 ? Math.max(0, index - 1) : Math.min(count - 1, index + 1);
}
