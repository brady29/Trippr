import { z } from "zod";
import type { AssistantChangeCard, AssistantProposal } from "./assistant";

/**
 * Trip chat (feature 7): one group chat per trip, with @mentions, #references to stops and ideas, photos, and
 * Gadaboo in the room when someone writes @gadaboo. Activity comments and the agent's changes show up as small
 * lines, so the trip's talk is in one place.
 */

export const CHAT_MAX_TEXT = 2000;
export const CHAT_MAX_IMAGES = 4;
export const CHAT_PAGE_SIZE = 50;
/** How many recent messages @gadaboo reads. */
export const CHAT_AGENT_HISTORY = 30;
/** Write @gadaboo to bring the agent in. */
export const CHAT_AGENT_HANDLE = "gadaboo";

/** member: written by a person; agent: Gadaboo's answer; system: "Sam commented on Hot pot"; card: suggested changes. */
export const CHAT_MESSAGE_KINDS = ["member", "agent", "system", "card"] as const;
export type ChatMessageKind = (typeof CHAT_MESSAGE_KINDS)[number];

/** A link to something in the trip, shown as a chip that opens it. */
export const CHAT_REF_KINDS = ["stop", "activity", "leg", "stay"] as const;
export type ChatRefKind = (typeof CHAT_REF_KINDS)[number];

export const chatRef = z.object({
  kind: z.enum(CHAT_REF_KINDS),
  id: z.string().min(1).max(80),
  label: z.string().trim().min(1).max(120),
});
export type ChatRef = z.infer<typeof chatRef>;

export interface ChatPerson {
  id: string;
  name: string;
}

/** A photo kept for the trip; GET /files/:fileId gives a short-lived address to show it. */
export interface ChatAttachment {
  fileId: string;
}

/** What a small line is about. */
export type ChatAbout = { kind: "comment"; activityId: string } | { kind: "change"; changeSetId: string };

export interface ChatMessage {
  id: string;
  tripId: string;
  kind: ChatMessageKind;
  /** Empty once deleted. */
  text: string;
  createdAt: string;
  editedAt: string | null;
  /** Deleted messages stay in place and show "Message deleted". */
  deletedAt: string | null;
  /** Who wrote it (member messages and small lines); null for Gadaboo and for messages from Telegram. */
  author: ChatPerson | null;
  /** Written in the linked Telegram group: the sender's name there. */
  telegramName?: string | null;
  refs: ChatRef[];
  attachments: ChatAttachment[];
  /** Members mentioned with @. */
  mentions: string[];
  /** Agent answers and suggestion cards: who asked Gadaboo. Their role decided what it could change. */
  askedBy: ChatPerson | null;
  /** Suggested changes an editor can apply from the chat. */
  proposals: AssistantProposal[];
  /** Changes Gadaboo made, each with an Undo. */
  changes: AssistantChangeCard[];
  about: ChatAbout | null;
  /** Gadaboo is still writing it. */
  streaming: boolean;
  /** Why Gadaboo's answer stopped early. */
  error: string | null;
}

/** POST /trips/:id/chat as JSON, or as multipart with `text`, `refs` (JSON) and up to 4 photos. */
export const chatPostBody = z.object({
  text: z.string().trim().max(CHAT_MAX_TEXT, `Keep messages under ${CHAT_MAX_TEXT} characters`).default(""),
  refs: z.array(chatRef).max(10).default([]),
});
export type ChatPostBody = z.input<typeof chatPostBody>;

/** PATCH /messages/:id. */
export const chatEditBody = z.object({
  text: z.string().trim().min(1, "Write something").max(CHAT_MAX_TEXT, `Keep messages under ${CHAT_MAX_TEXT} characters`),
});

/** GET /trips/:id/chat?before=<message id>&limit=50. */
export const chatPageQuery = z.object({
  before: z.string().min(1).max(80).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(CHAT_PAGE_SIZE),
});

export interface ChatPage {
  /** Oldest first. */
  messages: ChatMessage[];
  /** There are older messages before the first one. */
  hasMore: boolean;
  unread: number;
  /** When this member last read the chat. */
  readUpTo: string | null;
  /** Whether @gadaboo answers here. */
  agent: boolean;
  /** Whether photos can be sent (somewhere to keep them is set up). */
  photos: boolean;
  /** For @mentions. */
  members: ChatPerson[];
  /** Whether this member can apply suggested changes (editors and owners). */
  canApply: boolean;
}

/** GET /trips/:id/chat/unread: the Chat tab's badge. enabled is false when chat is off (or for the demo). */
export interface ChatUnread {
  enabled: boolean;
  unread: number;
}

/** PUT /trips/:id/chat/read: read up to now. */
export interface ChatReadResult {
  readUpTo: string;
  unread: number;
}

/** POST /trips/:id/chat/suggestions: post suggestions from my agent panel to the chat for an editor to apply. */
export const chatSuggestBody = z.object({ proposalIds: z.array(z.string().min(1).max(80)).min(1).max(5) });

/** POST /messages/:id/proposals/:proposalId/apply and .../dismiss. */
export interface ChatProposalResult {
  message: ChatMessage;
}

/** POST /trips/:id/chat/transcribe: a voice clip as text, to check before sending. */
export interface ChatTranscript {
  text: string;
}

/** The live event (GET /trips/:id/live, `change` with kind "chat"): a message was posted or changed. */
export interface ChatLive {
  kind: "chat";
  action: "new" | "update";
  message: ChatMessage;
}

/** The text shown for a deleted message. */
export const MESSAGE_DELETED = "Message deleted";

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether the text calls Gadaboo in: "@gadaboo" as a word, any case. */
export function mentionsAgent(text: string): boolean {
  return new RegExp(`(^|[^\\w@])@${CHAT_AGENT_HANDLE}(?![\\w])`, "i").test(text);
}

/**
 * The members a message mentions: "@Sam" or "@Sam Lee", any case, by full name or first name. A first name two
 * members share mentions neither, unless the full name is written.
 */
export function mentionsIn(text: string, members: readonly ChatPerson[]): string[] {
  const found = new Set<string>();
  const at = (name: string) => new RegExp(`(^|[^\\w@])@${escapeRe(name)}(?![\\w])`, "i").test(text);
  const firsts = new Map<string, number>();
  for (const m of members) {
    const first = m.name.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
    if (first) firsts.set(first, (firsts.get(first) ?? 0) + 1);
  }
  for (const m of members) {
    const name = m.name.trim();
    if (!name) continue;
    const first = name.split(/\s+/)[0]!;
    if (at(name) || (firsts.get(first.toLowerCase()) === 1 && at(first))) found.add(m.id);
  }
  return [...found];
}

/** "99+" past 99. */
export const unreadLabel = (n: number) => (n > 99 ? "99+" : String(n));
