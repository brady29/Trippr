import type { TripListItem } from "@gadaboo/contracts";

/**
 * Share to Gadaboo (spec feature 5, the small version this needs now): what another app shared arrives at /share as
 * a title, text and link in the address, and files kept by the service worker. The page sends it to a trip's inbox.
 */

/** The cache the service worker keeps shared files in (public/sw.js). */
export const SHARED_CACHE = "trippr-shared-v1";

/** One text for the inbox: title, text and link, each once (apps often repeat the link inside the text). */
export function sharedText(data: { title?: string | null; text?: string | null; url?: string | null }): string {
  const parts: string[] = [];
  for (const raw of [data.title, data.text, data.url]) {
    const v = raw?.trim();
    if (v && !parts.some((p) => p.includes(v))) parts.push(v);
  }
  return parts.join("\n").slice(0, 20_000);
}

/** Trips something can be added to: ones the member can edit, not put away. */
export const shareableTrips = (trips: readonly TripListItem[]) => trips.filter((t) => !t.archivedAt && (t.role === "owner" || t.role === "editor"));

/** The files the service worker kept, as Files, and forgets them. Empty when there are none or no cache here. */
export async function takeSharedFiles(count: number, store: Pick<CacheStorage, "open"> | undefined = typeof caches === "undefined" ? undefined : caches): Promise<File[]> {
  if (!store || !count) return [];
  const cache = await store.open(SHARED_CACHE);
  const files: File[] = [];
  for (let i = 0; i < Math.min(count, 3); i++) {
    const key = `/shared-file/${i}`;
    const res = await cache.match(key);
    if (!res) continue;
    const blob = await res.blob();
    const name = decodeURIComponent(res.headers.get("x-name") ?? `file-${i}`);
    files.push(new File([blob], name, { type: res.headers.get("content-type") ?? blob.type }));
    await cache.delete(key);
  }
  return files;
}
