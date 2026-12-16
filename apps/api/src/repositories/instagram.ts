import type { InstagramAccountLink } from "@gadaboo/contracts";
import type { GraphClient } from "../db/graph";
import { newToken, nowIso } from "../ids";
import { cypher } from "./queries";
import type { TelegramLink } from "./telegram";

/** An Instagram code resolved to its trip and the member behind it; role is null once they've left the trip. */
export type InstagramLink = TelegramLink;

/** A linked Instagram account, with the person's Instagram username and name when Meta gave them. */
export interface InstagramAccount extends InstagramLink {
  username: string | null;
  name: string | null;
}

/** A refreshed access token as stored: `token` is ciphertext; `expiresAt` is null when Meta didn't say. */
export interface StoredToken {
  token: string;
  refreshedAt: string;
  expiresAt: string | null;
}

/** A link code works for a week, and only once (the bot replaces it when it is used). */
export const CODE_LIFETIME_MS = 7 * 24 * 3600_000;
const codesSince = () => new Date(Date.now() - CODE_LIFETIME_MS).toISOString();

/** Meta retries a webhook for up to 36 hours; message ids are kept a little longer than that. */
const SEEN_FOR_MS = 48 * 3600_000;
/** A message claimed this long ago and not done was cut off part way (its claim is refreshed every minute while it runs). */
export const CLAIM_FOR_MS = 3 * 60_000;
/** A message that keeps getting cut off is given up on after this many tries. */
const MAX_TRIES = 3;

/** A message kept while it is handled, so one cut off part way can be handled again. */
export interface UnfinishedMessage {
  mid: string;
  event: string;
  accountId: string;
}

/**
 * A new link code: 16 letters, digits, - or _, always with at least one digit, - or _, so a code is never mistaken
 * for an ordinary long word (and an ordinary word for a code).
 */
export function newLinkCode(): string {
  for (;;) {
    const code = newToken().slice(0, 16);
    if (/[0-9_-]/.test(code)) return code;
  }
}

export function instagramRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  const read = { readOnly: true };
  return {
    /** The member's current link code, if it hasn't run out or been used. */
    async code(tripId: string, userId: string): Promise<string | null> {
      const [row] = await db.query<{ code: string }>(q("instagram/code-get"), { tripId, userId, since: codesSince() }, read);
      return row?.code ?? null;
    },
    async setCode(tripId: string, userId: string, code: string): Promise<string | null> {
      const [row] = await db.query<{ code: string }>(q("instagram/code-set"), { tripId, userId, code, now: nowIso() });
      return row?.code ?? null;
    },
    /** Uses a link code (it is replaced at once, so it links one account): who it belonged to, or null. */
    async claimCode(code: string): Promise<InstagramLink | null> {
      const [row] = await db.query<InstagramLink>(q("instagram/code-claim"), {
        code,
        next: newLinkCode(),
        since: codesSince(),
        now: nowIso(),
      });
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
    /** The refreshed token (encrypted) for the server's token with this fingerprint, if there is one. */
    async token(fingerprint: string): Promise<StoredToken | null> {
      const [row] = await db.query<StoredToken>(q("instagram/token-get"), { fingerprint }, read);
      return row?.token ? { token: row.token, refreshedAt: row.refreshedAt, expiresAt: row.expiresAt ?? null } : null;
    },
    async setToken(fingerprint: string, token: string, expiresAt: string | null) {
      await db.query(q("instagram/token-set"), { fingerprint, token, expiresAt, now: nowIso() });
    },
    /**
     * True when this message should be handled now: the first time its id is seen, or when an earlier try was cut off
     * (claimed a few minutes ago and never done). The event is kept with it until done() is called, so unfinished()
     * can hand it back. Also forgets ids past the retry window.
     */
    async claim(mid: string, kept: { event: string; accountId: string }, now = Date.now()): Promise<boolean> {
      const [row] = await db.query<{ fresh: boolean }>(q("instagram/seen"), {
        mid,
        event: kept.event,
        accountId: kept.accountId,
        maxTries: MAX_TRIES,
        now: new Date(now).toISOString(),
        stale: new Date(now - CLAIM_FOR_MS).toISOString(),
      });
      await db.query(q("instagram/seen-prune"), { before: new Date(now - SEEN_FOR_MS).toISOString() });
      return Boolean(row?.fresh);
    },
    /** Still working on it: keeps the claim from going stale. */
    async touch(mid: string, now = Date.now()) {
      await db.query(q("instagram/seen-touch"), { mid, now: new Date(now).toISOString() });
    },
    async done(mid: string) {
      await db.query(q("instagram/seen-done"), { mid });
    },
    /** Messages cut off part way, to handle again (each goes through claim() again first). */
    async unfinished(now = Date.now()): Promise<UnfinishedMessage[]> {
      return db.query<UnfinishedMessage>(
        q("instagram/seen-unfinished"),
        { stale: new Date(now - CLAIM_FOR_MS).toISOString(), maxTries: MAX_TRIES },
        read,
      );
    },
  };
}
