import type { PushKind } from "@gadaboo/contracts";
import type { GraphClient } from "../db/graph";
import { nowIso } from "../ids";
import { cypher } from "./queries";

/**
 * One browser's push subscription (the keys come from PushSubscription.toJSON()), or the native app's device token
 * (kind fcm or apns, endpoint "<kind>:<token>", no keys).
 */
export interface StoredPushSubscription {
  kind: PushKind;
  endpoint: string;
  p256dh: string;
  auth: string;
  createdAt: string;
}

/**
 * Notifications: each member's settings (User.notifyJson), their browsers
 * ((:User)-[:PUSH_TO]->(:PushSubscription)), and the notices already sent
 * ((:NoticeSent {id, userId, day})).
 */
export function notifyRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  const read = { readOnly: true };
  return {
    /** Null when there is no such user. */
    async settings(userId: string): Promise<{ json: string | null; email: string | null } | null> {
      const [row] = await db.query<{ json: string | null; email: string | null }>(q("notify/settings"), { userId }, read);
      return row ? { json: row.json ? String(row.json) : null, email: row.email ? String(row.email) : null } : null;
    },
    async setSettings(userId: string, json: string): Promise<void> {
      await db.query(q("notify/settings-set"), { userId, json });
    },
    async pushAdd(userId: string, sub: { endpoint: string; p256dh: string; auth: string; kind?: PushKind }): Promise<void> {
      await db.query(q("notify/push-add"), { userId, ...sub, kind: sub.kind ?? "web", now: nowIso() });
    },
    async pushList(userId: string): Promise<StoredPushSubscription[]> {
      const rows = await db.query<StoredPushSubscription>(q("notify/push-list"), { userId }, read);
      return rows.map((r) => ({
        kind: r.kind === "fcm" || r.kind === "apns" ? r.kind : "web",
        endpoint: String(r.endpoint),
        p256dh: String(r.p256dh ?? ""),
        auth: String(r.auth ?? ""),
        createdAt: String(r.createdAt),
      }));
    },
    async pushRemove(userId: string, endpoint: string): Promise<void> {
      await db.query(q("notify/push-remove"), { userId, endpoint });
    },
    /** Forget a subscription the push service no longer knows, whoever it belonged to. */
    async pushDrop(endpoint: string): Promise<void> {
      await db.query(q("notify/push-drop"), { endpoint });
    },
    async telegramChats(userId: string): Promise<string[]> {
      const rows = await db.query<{ chatId: string }>(q("notify/telegram-chats"), { userId }, read);
      return rows.map((r) => String(r.chatId));
    },
    /** True when this call is the first to claim the notice; `claim` is a value unique to the caller. */
    async claim(id: string, userId: string, day: string, claim: string): Promise<boolean> {
      const [row] = await db.query<{ fresh: boolean }>(q("notify/sent-claim"), { id, userId, day, claim });
      return Boolean(row?.fresh);
    },
    async release(id: string): Promise<void> {
      await db.query(q("notify/sent-release"), { id });
    },
    /** Forget notices from before `before` (YYYY-MM-DD). */
    async prune(before: string): Promise<void> {
      await db.query(q("notify/sent-prune"), { before });
    },
  };
}

export type NotifyRepository = ReturnType<typeof notifyRepository>;
