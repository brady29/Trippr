import type { Me, Role } from "@gadaboo/contracts";
import type { GraphClient } from "../db/graph";
import { cypher } from "./queries";
import { num } from "./util";

/**
 * Guest accounts (spec feature 2): (:User {id: "guest_...", guest: true, createdAt, lastSeenAt}). Moving one to a
 * real account re-points what hangs off it; the trip-level data (memberships, expenses) is moved by the service.
 */
export function guestsRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  const read = { readOnly: true };
  const count = async (name: string, params: Record<string, unknown>) => num((await db.query<{ n: unknown }>(q(name), params))[0]?.n);
  return {
    async create(id: string, name: string, now: string): Promise<Me> {
      const [row] = await db.query<{ id: string; name: string; email: string | null; createdAt: string }>(q("guests/create"), { id, name, now });
      return { id: row!.id, name: row!.name, email: row!.email ?? null, guest: true, guestSince: row!.createdAt };
    },
    async ownedTrips(userId: string): Promise<number> {
      return num((await db.query<{ n: unknown }>(q("guests/owned-trips"), { userId }, read))[0]?.n);
    },
    /** The guest's trips, their role on each, and how many other people are on it. */
    async trips(guestId: string): Promise<{ id: string; role: Role; others: number }[]> {
      const rows = await db.query<{ id: string; role: Role; others: unknown }>(q("guests/trips"), { guestId }, read);
      return rows.map((r) => ({ id: String(r.id), role: r.role, others: num(r.others) }));
    },
    moveVotes: (guestId: string, userId: string) => count("guests/move-votes", { guestId, userId }),
    moveWrites: (guestId: string, userId: string) => count("guests/move-writes", { guestId, userId }),
    moveMade: (guestId: string, userId: string) => count("guests/move-made", { guestId, userId }),
    movePush: (guestId: string, userId: string) => count("guests/move-push", { guestId, userId }),
    moveCreatedBy: (guestId: string, userId: string) => count("guests/created-by", { guestId, userId }),
    moveTodos: (guestId: string, userId: string) =>
      count("guests/todos", { guestId, userId, guestQuoted: JSON.stringify(guestId), userQuoted: JSON.stringify(userId) }),
    moveShown: (guestId: string, userId: string) => count("guests/shown", { guestId, userId }),
    async threads(guestId: string): Promise<{ id: string; tripId: string }[]> {
      const rows = await db.query<{ id: string; tripId: string }>(q("guests/threads"), { guestId }, read);
      return rows.map((r) => ({ id: String(r.id), tripId: String(r.tripId) }));
    },
    async threadExists(id: string): Promise<boolean> {
      return num((await db.query<{ n: unknown }>(q("guests/thread-exists"), { id }, read))[0]?.n) > 0;
    },
    async moveThread(guestId: string, userId: string, oldId: string, newId: string): Promise<void> {
      await db.query(q("guests/move-thread"), { guestId, userId, oldId, newId });
    },
    /** True when the guest's taste quiz went to the account (it had none). */
    async moveTaste(guestId: string, userId: string): Promise<boolean> {
      const [row] = await db.query<{ moved: unknown }>(q("guests/taste"), { guestId, userId });
      return row?.moved === true;
    },
    /** Deletes the guest node with its agent threads and browsers. Only ever a guest. */
    async remove(guestId: string): Promise<void> {
      await db.query(q("guests/delete"), { guestId });
    },
    /** Guests not seen since `before` (an ISO time), oldest ids first. */
    async stale(before: string, limit = 200): Promise<string[]> {
      const rows = await db.query<{ id: string }>(q("guests/stale"), { before, limit }, read);
      return rows.map((r) => String(r.id));
    },
  };
}

export type GuestsRepository = ReturnType<typeof guestsRepository>;
