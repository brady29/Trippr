import { hasRole, INBOX_UPLOAD, MB, type TripListItem } from "@gadaboo/contracts";

/**
 * Sharing to Gadaboo from another app (spec feature 5): the manifest's share_target POSTs the shared title, text,
 * link and files to /share. The service worker (public/sw.js) keeps them in Cache Storage and opens /share, which asks
 * which trip they're for. Links and text go to the trip's inbox like a paste, files like an upload; "New trip" starts
 * one from them instead.
 */

/** Where the service worker keeps the latest share. Must match SHARE_CACHE in public/sw.js. */
export const SHARE_CACHE = "gadaboo-share-v1";
export const SHARE_META = "/share/meta";

export interface Shared {
  title: string;
  text: string;
  url: string;
  files: File[];
}

export const EMPTY_SHARE: Shared = { title: "", text: "", url: "", files: [] };

const clean = (v: string | null | undefined) => (v ?? "").trim();

/** A share that came as a plain GET (no service worker yet): /share?title=…&text=…&url=… */
export function sharedFromParams(params: URLSearchParams): Shared {
  return { title: clean(params.get("title")), text: clean(params.get("text")), url: clean(params.get("url")), files: [] };
}

/**
 * The words of a share as one text: apps put the link in `url`, in `text`, or both, and often a title that repeats
 * the caption. Each part once, link last.
 */
export function sharedText(shared: Pick<Shared, "title" | "text" | "url">): string {
  const text = clean(shared.text);
  const title = clean(shared.title);
  const url = clean(shared.url);
  const parts = [title && !text.includes(title) ? title : "", text, url && !text.includes(url) ? url : ""];
  return parts.filter(Boolean).join("\n").slice(0, 20_000);
}

/** Why this share can't go to a trip as it is, or null when it can. */
export function shareProblem(text: string, files: readonly Pick<File, "name" | "size">[]): string | null {
  if (!text.trim() && !files.length) return "Nothing came through. Paste a link or choose a file instead.";
  if (files.length > INBOX_UPLOAD.maxFiles) return `Gadaboo takes up to ${INBOX_UPLOAD.maxFiles} files at a time. Remove ${files.length - INBOX_UPLOAD.maxFiles}.`;
  const big = files.find((f) => f.size > INBOX_UPLOAD.maxBytes);
  if (big) return `${big.name} is too big. Files can be up to ${INBOX_UPLOAD.maxBytes / MB} MB.`;
  return null;
}

export type ShareRequest = { kind: "paste"; path: string; body: { text: string } } | { kind: "upload"; path: string; files: File[]; text: string };

/**
 * What to send to a trip's inbox: files go to the upload route with the text alongside (one message), text alone to
 * the paste route.
 */
export function shareRequest(tripId: string, text: string, files: File[]): ShareRequest | null {
  const words = text.trim();
  if (files.length) return { kind: "upload", path: `/trips/${tripId}/inbox/upload`, files: files.slice(0, INBOX_UPLOAD.maxFiles), text: words };
  if (words) return { kind: "paste", path: `/trips/${tripId}/inbox`, body: { text: words } };
  return null;
}

/** Trips a share can go to: ones where I can add to the inbox (editors and owners), not the demo or archived ones. */
export function shareableTrips(trips: readonly TripListItem[]): TripListItem[] {
  return trips.filter((t) => hasRole(t.role, "editor") && !t.demo && !t.archivedAt).sort((a, b) => a.startDate.localeCompare(b.startDate));
}

// --- the service worker's copy -------------------------------------------------------------------------------

interface SharedMeta {
  title?: string;
  text?: string;
  url?: string;
  files?: { key: string; name: string; type: string }[];
}

/** The share the service worker kept, or null when there is none (or Cache Storage isn't there). */
export async function receivedShare(): Promise<Shared | null> {
  if (typeof caches === "undefined") return null;
  const cache = await caches.open(SHARE_CACHE);
  const metaRes = await cache.match(SHARE_META);
  if (!metaRes) return null;
  const meta = (await metaRes.json()) as SharedMeta;
  const files: File[] = [];
  for (const f of meta.files ?? []) {
    const res = await cache.match(f.key);
    if (res) files.push(new File([await res.blob()], f.name, { type: f.type }));
  }
  return { title: clean(meta.title), text: clean(meta.text), url: clean(meta.url), files };
}

/** Forgets the kept share once it's been sent (or dropped). */
export async function forgetShare(): Promise<void> {
  if (typeof caches !== "undefined") await caches.delete(SHARE_CACHE);
}
