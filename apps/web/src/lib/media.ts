"use client";

import type { MediaItem, MediaResponse } from "@gadaboo/contracts";
import { keys } from "./query-keys";
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { useAuth } from "./auth";
import { rubberBand } from "./rubber-band";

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
    queryKey: keys.media(tripId, activityId ?? ""),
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

/**
 * Which photo or clip a vertical swipe on the card lands on: up goes on to the next, down goes back, and a short
 * drag stays where it is. It stops at either end.
 */
export function swipeMedia(index: number, count: number, dy: number, height: number): number {
  if (count <= 1) return 0;
  const need = Math.min(90, height * 0.18);
  if (dy <= -need) return Math.min(count - 1, index + 1);
  if (dy >= need) return Math.max(0, index - 1);
  return Math.min(count - 1, Math.max(0, index));
}

/**
 * How far the photos follow a vertical drag: all the way between items, and past either end on a rubber band that
 * gets stiffer the further it is pulled, so the first or last photo says it is the end and springs back.
 */
export function dragMedia(index: number, count: number, dy: number, height = 600): number {
  const pastEnd = (dy > 0 && index <= 0) || (dy < 0 && index >= count - 1);
  return pastEnd ? rubberBand(dy, height) : dy;
}
