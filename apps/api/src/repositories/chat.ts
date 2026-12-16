import type { Role } from "@gadaboo/contracts";
import type { GraphClient } from "../db/graph";
import { cypher } from "./queries";

/**
 * What a Message node holds. Lists and cards are JSON strings, since Neo4j can't keep a list of maps on a node.
 * authorName and askedByName are kept for members who have since left the trip.
 */
export interface MessageProps {
  id: string;
  tripId: string;
  kind: string;
  text: string;
  createdAt: string;
  editedAt?: string | null;
  deletedAt?: string | null;
  authorId?: string | null;
  authorName?: string | null;
  telegramName?: string | null;
  refsJson?: string;
  attachmentsJson?: string;
  mentionsJson?: string;
  askedById?: string | null;
  askedByName?: string | null;
  /** {proposals, changes} */
  cardJson?: string | null;
  aboutJson?: string | null;
  streaming?: boolean;
  error?: string | null;
}

const toProps = (p: Record<string, unknown>): MessageProps => p as unknown as MessageProps;

/** Trip chat: (:User)-[:WROTE]->(:Message)-[:IN]->(:Trip), and (:User)-[:READ_UP_TO {at}]->(:Trip). */
export function chatRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  const read = { readOnly: true };
  return {
    async create(props: MessageProps): Promise<MessageProps | null> {
      const [row] = await db.query<{ m: Record<string, unknown> }>(q("chat/create"), { tripId: props.tripId, authorId: props.authorId ?? null, props });
      return row ? toProps(row.m) : null;
    },
    async get(id: string, userId: string): Promise<{ message: MessageProps; tripId: string; role: Role | null } | null> {
      const [row] = await db.query<{ m: Record<string, unknown>; tripId: string; role: Role | null }>(q("chat/get"), { id, userId }, read);
      return row ? { message: toProps(row.m), tripId: String(row.tripId), role: row.role ?? null } : null;
    },
    /** Newest first. */
    async page(tripId: string, before: { at: string; id: string } | null, limit: number): Promise<MessageProps[]> {
      const rows = await db.query<{ m: Record<string, unknown> }>(
        q("chat/page"),
        { tripId, beforeAt: before?.at ?? null, beforeId: before?.id ?? null, limit: Math.floor(limit) },
        read,
      );
      return rows.map((r) => toProps(r.m));
    },
    async update(id: string, props: Partial<MessageProps>): Promise<MessageProps | null> {
      const [row] = await db.query<{ m: Record<string, unknown> }>(q("chat/update"), { id, props });
      return row ? toProps(row.m) : null;
    },
    async markRead(tripId: string, userId: string, at: string): Promise<string | null> {
      const [row] = await db.query<{ at: string }>(q("chat/read-set"), { tripId, userId, at });
      return row?.at ?? null;
    },
    async unread(tripId: string, userId: string): Promise<{ readUpTo: string | null; unread: number }> {
      const [row] = await db.query<{ readUpTo: string | null; unread: number }>(q("chat/unread"), { tripId, userId }, read);
      return { readUpTo: row?.readUpTo ?? null, unread: Number(row?.unread ?? 0) };
    },
  };
}

export type ChatRepository = ReturnType<typeof chatRepository>;
