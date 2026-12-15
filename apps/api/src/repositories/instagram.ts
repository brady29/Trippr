import type { InstagramAccountLink } from "@trippr/contracts";
import type { GraphClient } from "../db/graph";
import { nowIso } from "../ids";
import { cypher } from "./queries";
import type { TelegramLink } from "./telegram";

/** An Instagram code resolved to its trip and the member behind it; role is null once they've left the trip. */
export type InstagramLink = TelegramLink;

/** A linked Instagram account, with the person's Instagram username and name when Meta gave them. */
export interface InstagramAccount extends InstagramLink {
  username: string | null;
  name: string | null;
}

/** Meta retries a webhook for up to 36 hours; message ids are kept a little longer than that. */
const SEEN_FOR_MS = 48 * 3600_000;

export function instagramRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  const read = { readOnly: true };
  return {
    async code(tripId: string, userId: string): Promise<string | null> {
      const [row] = await db.query<{ code: string }>(q("instagram/code-get"), { tripId, userId }, read);
      return row?.code ?? null;
    },
    async setCode(tripId: string, userId: string, code: string): Promise<string | null> {
      const [row] = await db.query<{ code: string }>(q("instagram/code-set"), { tripId, userId, code, now: nowIso() });
      return row?.code ?? null;
    },
    async byCode(code: string): Promise<InstagramLink | null> {
      const [row] = await db.query<InstagramLink>(q("instagram/by-code"), { code }, read);
      return row ?? null;
    },
    async link(igsid: string, tripId: string, userId: string, username: string | null, name: string | null) {
      await db.query(q("instagram/link"), { igsid, tripId, userId, username, name, now: nowIso() });
    },
    async account(igsid: string): Promise<InstagramAccount | null> {
      const [row] = await db.query<InstagramAccount>(q("instagram/account"), { igsid }, read);
      return row ?? null;
    },
    async list(tripId: string): Promise<InstagramAccountLink[]> {
      const rows = await db.query<InstagramAccountLink>(q("instagram/list"), { tripId }, read);
      return rows.map((r) => ({ igsid: String(r.igsid), username: r.username, name: r.name, linkedAt: r.linkedAt, linkedBy: r.linkedBy }));
    },
    /** Returns false when the account wasn't linked (to that trip). */
    async unlink(igsid: string, tripId: string | null): Promise<boolean> {
      const rows = await db.query<{ ok: number }>(q("instagram/unlink"), { igsid, tripId });
      return rows.length > 0;
    },
    /** The refreshed token for the server's token with this fingerprint, if there is one. */
    async token(fingerprint: string): Promise<{ token: string; refreshedAt: string } | null> {
      const [row] = await db.query<{ token: string; refreshedAt: string }>(q("instagram/token-get"), { fingerprint }, read);
      return row?.token ? row : null;
    },
    async setToken(fingerprint: string, token: string) {
      await db.query(q("instagram/token-set"), { fingerprint, token, now: nowIso() });
    },
    /** True the first time a message id is seen; also forgets ids past the retry window. */
    async fresh(mid: string): Promise<boolean> {
      const now = Date.now();
      const [row] = await db.query<{ fresh: boolean }>(q("instagram/seen"), { mid, now: new Date(now).toISOString() });
      await db.query(q("instagram/seen-prune"), { before: new Date(now - SEEN_FOR_MS).toISOString() });
      return Boolean(row?.fresh);
    },
  };
}
