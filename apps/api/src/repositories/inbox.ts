import { INBOX_LOOKUP_STATES, type HeldMessage, type InboxItem, type InboxMessage, type InboxMessageMeta, type InboxKind, type InboxLookupState, type InboxSource, type InboxStatus, type InboxSuggestion, type Role } from "@gadaboo/contracts";
import type { GraphClient } from "../db/graph";
import { newId, nowIso } from "../ids";
import { cypher } from "./queries";
import { str } from "./util";
import type { ExtractedItem } from "../services/inbox/reader";

type Row = Record<string, unknown>;

function parseSuggestion(json: unknown): InboxSuggestion | null {
  if (typeof json !== "string" || !json) return null;
  try {
    return JSON.parse(json) as InboxSuggestion;
  } catch {
    return null;
  }
}

const toItem = (r: Row): InboxItem => ({
  id: String(r.id),
  tripId: String(r.tripId),
  messageId: String(r.messageId),
  source: (r.source as InboxSource) ?? "paste",
  from: str(r.sender),
  fromName: str(r.senderName),
  subject: str(r.subject),
  receivedAt: String(r.receivedAt),
  kind: (r.kind as InboxKind) ?? "unknown",
  status: (r.status as InboxStatus) ?? "pending",
  summary: String(r.summary ?? ""),
  suggestion: parseSuggestion(r.suggestionJson),
  stopId: str(r.stopId),
  stopLabel: str(r.stopLabel),
  note: str(r.note),
  appliedBy: str(r.appliedBy),
  appliedAt: str(r.appliedAt),
  lookup: (INBOX_LOOKUP_STATES as readonly unknown[]).includes(r.lookup) ? (r.lookup as InboxLookupState) : "skipped",
});

function parseNames(json: unknown): string[] {
  if (typeof json !== "string" || !json) return [];
  try {
    const names = JSON.parse(json) as unknown;
    return Array.isArray(names) ? names.filter((n): n is string => typeof n === "string") : [];
  } catch {
    return [];
  }
}

const toMessage = (r: Row): InboxMessageMeta => ({
  id: String(r.id),
  source: (r.source as InboxSource) ?? "paste",
  from: str(r.sender),
  fromName: str(r.senderName),
  subject: str(r.subject),
  receivedAt: String(r.receivedAt),
  attachments: parseNames(r.attachmentsJson),
});

/** A held message with what the matcher and the reader need again when it's added to a trip. */
export interface StoredHeldMessage extends HeldMessage {
  userId: string;
  /** What the reader found (null: reading failed, so read it again); the text is only on `heldMessage`. */
  items: ExtractedItem[] | null;
  text?: string;
  /** Whether the sender was verified as the person themselves. */
  verified: boolean;
  /** The traveller count prices were read with. */
  travellers: number;
}

function parseItems(json: unknown): ExtractedItem[] | null {
  if (typeof json !== "string" || !json) return null;
  try {
    const items = JSON.parse(json) as unknown;
    return Array.isArray(items) ? (items as ExtractedItem[]) : null;
  } catch {
    return null;
  }
}

const toHeld = (r: Row): StoredHeldMessage => {
  const items = parseItems(r.itemsJson);
  return {
    id: String(r.id),
    userId: String(r.userId),
    receivedAt: String(r.receivedAt),
    from: str(r.sender),
    fromName: str(r.senderName),
    subject: str(r.subject),
    summaries: (items ?? []).map((i) => i.summary).filter(Boolean),
    status: (["waiting", "assigned", "dismissed"] as const).find((s) => s === r.status) ?? "waiting",
    tripId: str(r.tripId),
    note: str(r.note),
    items,
    ...(typeof r.text === "string" ? { text: r.text } : {}),
    verified: r.verified === true,
    travellers: typeof r.travellers === "number" && r.travellers >= 1 ? r.travellers : 1,
  };
};

export interface NewInboxItem {
  tripId: string;
  messageId: string;
  source: InboxSource;
  from: string | null;
  fromName: string | null;
  subject: string | null;
  kind: InboxKind;
  status: InboxStatus;
  summary: string;
  suggestion: InboxSuggestion | null;
  stopId: string | null;
  stopLabel: string | null;
  note: string | null;
  /** Defaults to "skipped". */
  lookup?: InboxLookupState;
}

export interface InboxUpdate {
  status: InboxStatus;
  note: string | null;
  stopId: string | null;
  stopLabel: string | null;
  suggestion: InboxSuggestion | null;
  appliedBy?: string | null;
  appliedAt?: string | null;
  /** Left as it is when absent. */
  lookup?: InboxLookupState;
}

/** How many messages each trip keeps (with up to 60,000 characters of text each). */
export const MESSAGES_KEPT = 300;

/**
 * Inbox items and the messages they came from hang off their trip; the trip also holds its address (its handle, and
 * the secret part of the older +token address).
 */
export function inboxRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  const read = { readOnly: true };
  return {
    async create(item: NewInboxItem): Promise<string> {
      const id = newId("ib");
      await db.query(q("inbox/create"), {
        ...item,
        id,
        suggestionJson: item.suggestion ? JSON.stringify(item.suggestion) : null,
        receivedAt: nowIso(),
        lookup: item.lookup ?? "skipped",
      });
      return id;
    },
    async list(tripId: string, limit = 100): Promise<InboxItem[]> {
      return (await db.query<Row>(q("inbox/list"), { tripId, limit }, read)).map(toItem);
    },
    async get(id: string): Promise<InboxItem | null> {
      const [row] = await db.query<Row>(q("inbox/get"), { id }, read);
      return row ? toItem(row) : null;
    },
    async update(id: string, patch: InboxUpdate): Promise<void> {
      await db.query(q("inbox/update"), {
        id,
        status: patch.status,
        note: patch.note,
        stopId: patch.stopId,
        stopLabel: patch.stopLabel,
        suggestionJson: patch.suggestion ? JSON.stringify(patch.suggestion) : null,
        appliedBy: patch.appliedBy ?? null,
        appliedAt: patch.appliedAt ?? null,
        lookup: patch.lookup ?? null,
      });
    },
    async getToken(tripId: string): Promise<string | null> {
      const [row] = await db.query<{ token: string | null }>(q("inbox/token-get"), { tripId }, read);
      return row?.token ?? null;
    },
    async setToken(tripId: string, token: string): Promise<string> {
      await db.query(q("inbox/token-set"), { tripId, token });
      return token;
    },
    async getHandle(tripId: string): Promise<string | null> {
      const [row] = await db.query<{ handle: string | null }>(q("inbox/handle-get"), { tripId }, read);
      return row?.handle ?? null;
    },
    /** Null when another trip, or a person as their username, already has `handle`. */
    async setHandle(tripId: string, handle: string): Promise<string | null> {
      try {
        const [row] = await db.query<{ handle: string }>(q("inbox/handle-set"), { tripId, handle });
        return row?.handle ?? null;
      } catch (e) {
        // Two trips taking the same handle at once: the unique constraint stops the second.
        if (e instanceof Error && /unique|constraint|already exists/i.test(e.message)) return null;
        throw e;
      }
    },
    /**
     * The trip's handle, `handle` when it had none; null when it had none and another trip or a person has `handle`.
     */
    async ensureHandle(tripId: string, handle: string): Promise<string | null> {
      try {
        const [row] = await db.query<{ handle: string | null }>(q("inbox/handle-ensure"), { tripId, handle });
        return row?.handle ?? null;
      } catch (e) {
        if (e instanceof Error && /unique|constraint|already exists/i.test(e.message)) return null;
        throw e;
      }
    },
    async tripByHandle(handle: string): Promise<{ tripId: string; name: string } | null> {
      const [row] = await db.query<{ tripId: string; name: string }>(q("inbox/trip-by-handle"), { handle }, read);
      return row ?? null;
    },
    /** Keeps a message sent to the trip; `id` is what its items carry as messageId. */
    async createMessage(message: {
      id: string;
      tripId: string;
      source: InboxSource;
      from: string | null;
      fromName: string | null;
      subject: string | null;
      text: string;
      attachments: string[];
    }): Promise<void> {
      const { attachments, ...rest } = message;
      await db.query(q("inbox/message-create"), { ...rest, attachmentsJson: JSON.stringify(attachments), receivedAt: nowIso() });
      // Only the newest are kept; an older item then just has no message to open.
      await db.query(q("inbox/message-prune"), { tripId: message.tripId, keep: MESSAGES_KEPT });
    },
    async messages(tripId: string, limit = 100): Promise<InboxMessageMeta[]> {
      return (await db.query<Row>(q("inbox/message-list"), { tripId, limit }, read)).map(toMessage);
    },
    async message(tripId: string, id: string): Promise<InboxMessage | null> {
      const [row] = await db.query<Row>(q("inbox/message-get"), { tripId, id }, read);
      return row ? { ...toMessage(row), text: typeof row.text === "string" ? row.text : "" } : null;
    },
    /** Counts one more unverified email to the trip's address today (UTC); returns today's count so far. */
    async countTripInbound(tripId: string, day: string): Promise<number> {
      const [row] = await db.query<{ count: number }>(q("inbox/inbound-count-trip"), { tripId, day });
      return Number(row?.count ?? 0);
    },
    async tripByToken(token: string): Promise<string | null> {
      const [row] = await db.query<{ tripId: string }>(q("inbox/trip-by-token"), { token }, read);
      return row?.tripId ?? null;
    },
    async ensureHub(hub: {
      hubId: string;
      kind: "station" | "airport";
      code: string | null;
      name: string;
      cityCode: string | null;
      cityName: string | null;
      lat: number | null;
      lon: number | null;
    }): Promise<{ hubId: string; kind: "station" | "airport" }> {
      const [row] = await db.query<{ hubId: string; kind: "station" | "airport" }>(q("inbox/hub-ensure"), hub);
      return row!;
    },
    async holdMessage(message: {
      userId: string;
      from: string | null;
      fromName: string | null;
      subject: string | null;
      text: string;
      items: ExtractedItem[] | null;
      verified: boolean;
      travellers: number;
      note: string | null;
    }): Promise<string> {
      const id = newId("hm");
      const { items, ...rest } = message;
      await db.query(q("inbox/held-create"), { ...rest, id, itemsJson: items ? JSON.stringify(items) : null, receivedAt: nowIso() });
      return id;
    },
    async heldMessages(userId: string, limit = 50): Promise<StoredHeldMessage[]> {
      return (await db.query<Row>(q("inbox/held-list"), { userId, limit }, read)).map(toHeld);
    },
    async heldMessage(id: string): Promise<StoredHeldMessage | null> {
      const [row] = await db.query<Row>(q("inbox/held-get"), { id }, read);
      return row ? toHeld(row) : null;
    },
    async updateHeld(id: string, patch: { status: HeldMessage["status"]; tripId: string | null; note: string | null }): Promise<void> {
      await db.query(q("inbox/held-update"), { id, ...patch });
    },
    /** Counts one more unverified email for `userId` today (UTC); returns today's count so far. */
    async countInbound(userId: string, day: string): Promise<number> {
      const [row] = await db.query<{ count: number }>(q("inbox/inbound-count"), { userId, day });
      return Number(row?.count ?? 0);
    },
    async memberByEmail(tripId: string, email: string): Promise<{ id: string; name: string | null; role: Role | null } | null> {
      const [row] = await db.query<{ id: string; name: string | null; role: Role | null }>(q("inbox/member-by-email"), { tripId, email }, read);
      return row ?? null;
    },
  };
}
