"use client";

import { dehydrate, hydrate, type DehydratedState, type Query, type QueryClient } from "@tanstack/react-query";
import { offlineStore } from "./offline-store";
import { keys } from "./query-keys";

/**
 * Keeps the API answers this account has seen on the device, so the trip
 * still opens without a connection: on hotel Wi-Fi that drops, on a train, or
 * where the API can't be reached at all. Saved per account and forgotten on
 * sign-out.
 */

/** Answers that are too big, too personal to a moment, or useless offline: by the first part of their key. */
const SKIP = new Set<string>([keys.all.travelOptions, keys.all.paths, keys.all.cities, keys.all.invites, keys.all.graphs].map((prefix) => prefix[0]));
/**
 * The same, for answers kept under the activities prefix so that votes and edits refresh them (keys.search and
 * keys.suggestions): by the third part of their key, after the trip.
 */
const ACTIVITIES = keys.all.activities[0];
const SKIP_ACTIVITIES = new Set<string>([keys.search("", null)[2], keys.suggestions("", "", {})[2]]);
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_BYTES = 8 * 1024 * 1024;

export const cacheKey = (userId: string) => `queries:${userId}`;

/**
 * When this visit to the app began. This module loads with the app (the sign-in code needs it), before any request
 * goes out; an answer restored from the device keeps the time it was first fetched, which is earlier.
 */
const VISIT_STARTED_AT = Date.now();

/** Whether an answer came from the API during this visit, as against the copy saved on the device last time. */
export function fetchedThisVisit(updatedAt: number): boolean {
  return updatedAt >= VISIT_STARTED_AT;
}

/** Whether answers under this key are never saved on the device. */
export function skipped(queryKey: readonly unknown[]): boolean {
  const [head, , kind] = queryKey;
  if (typeof head !== "string" || SKIP.has(head)) return true;
  return head === ACTIVITIES && typeof kind === "string" && SKIP_ACTIVITIES.has(kind);
}

export function shouldPersist(query: Pick<Query, "queryKey" | "state">, now = Date.now()): boolean {
  if (skipped(query.queryKey)) return false;
  return query.state.status === "success" && now - query.state.dataUpdatedAt < MAX_AGE_MS;
}

/** The saved answers, newest first, cut to fit the size limit (big activity pages go first). */
export function snapshot(client: QueryClient, now = Date.now()): DehydratedState {
  const state = dehydrate(client, { shouldDehydrateQuery: (q) => shouldPersist(q, now), shouldDehydrateMutation: () => false });
  let size = JSON.stringify(state).length;
  if (size <= MAX_BYTES) return state;
  const queries = [...state.queries].sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt);
  while (queries.length && size > MAX_BYTES) {
    const dropped = queries.pop()!;
    size -= JSON.stringify(dropped).length;
  }
  return { ...state, queries };
}

export async function restore(client: QueryClient, userId: string): Promise<{ savedAt: number } | null> {
  const saved = await offlineStore.get<{ savedAt: number; state: DehydratedState }>(cacheKey(userId));
  if (!saved?.state) return null;
  // hydrate never overwrites newer answers already in the cache. Answers an older version saved and this one skips
  // stay out.
  hydrate(client, { ...saved.state, queries: saved.state.queries.filter((q) => !skipped(q.queryKey)) });
  return { savedAt: saved.savedAt };
}

/**
 * Combine what's saved with a new snapshot, keeping the newer answer for each
 * query. Several tabs (and the hidden frames that save a trip for offline)
 * write to the same place, so none may wipe out what another saved. Saved
 * answers that are now skipped (an older version kept them) are dropped.
 */
export function mergeStates(saved: DehydratedState | undefined, next: DehydratedState, now = Date.now()): DehydratedState {
  const byHash = new Map<string, DehydratedState["queries"][number]>();
  for (const q of saved?.queries ?? []) if (now - q.state.dataUpdatedAt < MAX_AGE_MS && !skipped(q.queryKey)) byHash.set(q.queryHash, q);
  for (const q of next.queries) {
    const old = byHash.get(q.queryHash);
    if (!old || old.state.dataUpdatedAt <= q.state.dataUpdatedAt) byHash.set(q.queryHash, q);
  }
  const queries = [...byHash.values()].sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt);
  let size = JSON.stringify(queries).length;
  while (queries.length && size > MAX_BYTES) size -= JSON.stringify(queries.pop()).length;
  return { mutations: [], queries };
}

/** Save now and whenever answers change (at most every two seconds). Returns the unsubscribe. */
export function startPersisting(client: QueryClient, userId: string): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const save = async () => {
    timer = null;
    const saved = await offlineStore.get<{ savedAt: number; state: DehydratedState }>(cacheKey(userId));
    await offlineStore.set(cacheKey(userId), { savedAt: Date.now(), state: mergeStates(saved?.state, snapshot(client)) });
  };
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success") return;
    if (!timer) timer = setTimeout(() => void save(), 2000);
  });
  const onHide = () => document.visibilityState === "hidden" && void save();
  document.addEventListener("visibilitychange", onHide);
  return () => {
    unsubscribe();
    document.removeEventListener("visibilitychange", onHide);
    if (timer) clearTimeout(timer);
  };
}

/**
 * Forget this device's saved answers and pages (signing out). Expenses recorded offline and not sent yet stay in
 * their outbox (per account), so they go out the next time that account signs in here.
 */
export async function forgetDevice(): Promise<void> {
  await offlineStore.clearExcept("outbox:");
  try {
    navigator.serviceWorker?.controller?.postMessage({ type: "trippr:clear" });
  } catch {
    /* no service worker */
  }
}
