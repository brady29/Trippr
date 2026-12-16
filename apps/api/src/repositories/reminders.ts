import { PLACEHOLDER_NAME } from "@gadaboo/contracts";
import type { GraphClient } from "../db/graph";
import { cypher } from "./queries";

export interface ReminderMember {
  id: string;
  name: string;
  email: string | null;
  digestEmail: boolean;
}

export interface ReminderSettings {
  tripName: string;
  /** On unless someone turned it off. */
  telegram: boolean;
  members: ReminderMember[];
}

/** Daily reminders: who gets them, and which have gone out ((:ReminderSent {tripId, key, sentAt})). */
export function remindersRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  const read = { readOnly: true };
  return {
    trips: () => db.query<{ id: string; name: string }>(q("reminders/trips"), {}, read),
    async sentKeys(tripId: string): Promise<Set<string>> {
      const rows = await db.query<{ key: string }>(q("reminders/sent"), { tripId }, read);
      return new Set(rows.map((r) => String(r.key)));
    },
    /** `day` is the day the reminders were for (the job's today), so pruning by it works with --today too. */
    async markSent(tripId: string, keys: string[], day: string): Promise<void> {
      if (keys.length) await db.query(q("reminders/sent-add"), { tripId, keys, now: day });
    },
    async prune(tripId: string, before: string): Promise<void> {
      await db.query(q("reminders/sent-prune"), { tripId, before });
    },
    async settings(tripId: string): Promise<ReminderSettings | null> {
      const [row] = await db.query<{ name: string; telegram: boolean | null; members: (Partial<ReminderMember> & { id: string | null })[] }>(
        q("reminders/settings"),
        { tripId },
        read,
      );
      if (!row) return null;
      return {
        tripName: String(row.name ?? "Trip"),
        telegram: row.telegram !== false,
        members: (row.members ?? [])
          .filter((m) => m && m.id)
          .map((m) => ({ id: String(m.id), name: String(m.name ?? PLACEHOLDER_NAME), email: m.email ? String(m.email) : null, digestEmail: m.digestEmail === true })),
      };
    },
    async setTelegram(tripId: string, on: boolean): Promise<void> {
      await db.query(q("reminders/telegram-set"), { tripId, on });
    },
    async setEmail(tripId: string, userId: string, on: boolean): Promise<void> {
      await db.query(q("reminders/email-set"), { tripId, userId, on });
    },
  };
}
