"use client";

import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "./api";
import { offlineStore } from "./offline-store";

/**
 * Changes made without a connection that are safe to send later as they are
 * (new expenses: nothing else can conflict with them). Kept on the device per
 * account, so closing the tab doesn't lose them, and sent as soon as the API
 * answers again.
 */
export interface OutboxItem {
  id: string;
  tripId: string;
  kind: "expense";
  method: "POST";
  path: string;
  body: unknown;
  /** What to call it while it waits: "Ramen, 6,000 JPY". */
  label: string;
  at: string;
}

const EVENT = "gadaboo:outbox";
const keyFor = (userId: string) => `outbox:${userId}`;

export async function listOutbox(userId: string): Promise<OutboxItem[]> {
  return (await offlineStore.get<OutboxItem[]>(keyFor(userId))) ?? [];
}

async function save(userId: string, items: OutboxItem[]) {
  await offlineStore.set(keyFor(userId), items);
  if (typeof window !== "undefined") window.dispatchEvent(new Event(EVENT));
}

export async function enqueue(userId: string, item: Omit<OutboxItem, "id" | "at">): Promise<OutboxItem> {
  const full: OutboxItem = { ...item, id: `ob_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`, at: new Date().toISOString() };
  await save(userId, [...(await listOutbox(userId)), full]);
  return full;
}

export async function discard(userId: string, id: string) {
  await save(
    userId,
    (await listOutbox(userId)).filter((i) => i.id !== id),
  );
}

export const isNetworkError = (e: unknown) => e instanceof ApiError && e.code === "network";

/**
 * Send what's waiting, oldest first. Stops at the first network failure
 * (still offline); a refusal from the API (bad data, no longer a member) drops
 * that item and reports it.
 */
export async function flushOutbox(
  userId: string,
  send: (item: OutboxItem) => Promise<unknown> = (item) => api(item.path, { method: item.method, body: item.body }),
): Promise<{ sent: OutboxItem[]; refused: { item: OutboxItem; message: string }[] }> {
  const sent: OutboxItem[] = [];
  const refused: { item: OutboxItem; message: string }[] = [];
  for (const item of await listOutbox(userId)) {
    try {
      await send(item);
      sent.push(item);
    } catch (error) {
      if (isNetworkError(error)) break;
      refused.push({ item, message: error instanceof Error ? error.message : "Refused" });
    }
  }
  if (sent.length || refused.length) {
    const done = new Set([...sent, ...refused.map((r) => r.item)].map((i) => i.id));
    await save(
      userId,
      (await listOutbox(userId)).filter((i) => !done.has(i.id)),
    );
  }
  return { sent, refused };
}

/** What's waiting for a trip, kept fresh as items are added and sent. */
export function useOutbox(userId: string | undefined, tripId: string) {
  const [items, setItems] = useState<OutboxItem[]>([]);
  const reload = useCallback(async () => {
    if (!userId) return setItems([]);
    setItems((await listOutbox(userId)).filter((i) => i.tripId === tripId));
  }, [userId, tripId]);
  useEffect(() => {
    void reload();
    window.addEventListener(EVENT, reload);
    return () => window.removeEventListener(EVENT, reload);
  }, [reload]);
  return items;
}
