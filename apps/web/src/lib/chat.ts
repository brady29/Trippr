"use client";

import type { ChatLive, ChatMessage, ChatPage, ChatRef, ChatUnread } from "@gadaboo/contracts";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { useAuth } from "./auth";

/** Trip chat (feature 7): query keys, the unread badge, and how live messages go into the cache. */

/** Trips whose chat is on screen now, so new messages there aren't counted as unread. */
export const CHAT_OPEN = new Set<string>();

export const chatKey = (tripId: string) => ["chat", tripId] as const;
export const chatUnreadKey = (tripId: string) => ["chat-unread", tripId] as const;

/** Whether chat is on for this trip, and how many messages I haven't read. Off (and never asked again) when chat is off. */
export function useChatUnread(tripId: string | undefined) {
  const { status } = useAuth();
  return useQuery({
    queryKey: chatUnreadKey(tripId ?? ""),
    queryFn: () => api<ChatUnread>(`/trips/${tripId}/chat/unread`),
    enabled: Boolean(tripId) && status === "signedIn",
    staleTime: 60_000,
    retry: false,
  });
}

/** Messages in order, with `next` put in place of the one with its id or added in time order. */
export function mergeMessage(messages: readonly ChatMessage[], next: ChatMessage): ChatMessage[] {
  const at = messages.findIndex((m) => m.id === next.id);
  if (at >= 0) {
    // A streamed update that arrives after the finished message must not undo it.
    const old = messages[at]!;
    if (!old.streaming && next.streaming) return [...messages];
    const copy = [...messages];
    copy[at] = next;
    return copy;
  }
  const copy = [...messages, next];
  copy.sort((a, b) => (a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt.localeCompare(b.createdAt)));
  return copy;
}

/** A live chat event into the cached page and the badge. `open`: the chat is on screen, so it isn't unread. */
export function applyChatLive(qc: QueryClient, tripId: string, change: ChatLive, myId: string | undefined, open: boolean) {
  let added = false;
  qc.setQueryData<ChatPage>(chatKey(tripId), (page) => {
    if (!page) return page;
    added = !page.messages.some((m) => m.id === change.message.id);
    return { ...page, messages: mergeMessage(page.messages, change.message) };
  });
  const fromSomeoneElse = change.message.author?.id !== myId;
  if (change.action === "new" && fromSomeoneElse && !open) {
    qc.setQueryData<ChatUnread>(chatUnreadKey(tripId), (u) => (u ? { ...u, unread: u.unread + 1 } : u));
  }
  return added;
}

/** "#Chengdu"-style text for a picked reference. */
export const refText = (ref: Pick<ChatRef, "label">) => `#${ref.label.replace(/\s+/g, "")}`;

/** The references a message still mentions after editing (a chip whose #text was deleted goes too). */
export function refsInText(text: string, refs: readonly ChatRef[]): ChatRef[] {
  const seen = new Set<string>();
  return refs.filter((r) => {
    const key = `${r.kind}:${r.id}`;
    if (seen.has(key) || !text.includes(refText(r))) return false;
    seen.add(key);
    return true;
  });
}

/** Where a chip goes. */
export function refHref(tripId: string, ref: Pick<ChatRef, "kind" | "id">): string {
  switch (ref.kind) {
    case "stop":
      return `/trips/${tripId}/map?focus=${encodeURIComponent(`stop:${ref.id}`)}`;
    case "activity":
      return `/trips/${tripId}/map?focus=${encodeURIComponent(`act:${ref.id}`)}`;
    case "leg":
      return `/trips/${tripId}/map?focus=${encodeURIComponent(`leg:${ref.id}`)}`;
    case "stay":
      return `/trips/${tripId}/map?focus=${encodeURIComponent(`hotel:${ref.id}`)}`;
  }
}

/** "14:05" today, "Tue 14:05" this week, else "12 May". */
export function messageTime(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString("en-CA", { hour: "2-digit", minute: "2-digit", hour12: false });
  if (d.toDateString() === now.toDateString()) return time;
  if (now.getTime() - d.getTime() < 6 * 86_400_000) return `${d.toLocaleDateString("en-CA", { weekday: "short" })} ${time}`;
  return d.toLocaleDateString("en-CA", { day: "numeric", month: "short" });
}
