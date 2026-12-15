import { createHash } from "node:crypto";
import type { InstagramApi } from "./api";

interface TokenStore {
  token(fingerprint: string): Promise<{ token: string; refreshedAt: string } | null>;
  setToken(fingerprint: string, token: string): Promise<void>;
}

/** Refresh once the token in use is this old; Meta's long-lived tokens last 60 days. */
const REFRESH_AFTER_MS = 7 * 24 * 3600_000;
/** Look at most this often, per API instance. */
const CHECK_EVERY_MS = 24 * 3600_000;

/**
 * The Instagram access token to use. It starts as the one set on the server
 * (INSTAGRAM_ACCESS_TOKEN); once a week it is swapped for a fresh one, which
 * is kept in the graph so every instance and restart uses it. Setting a new
 * token on the server wins over a stored one.
 */
export function createTokenKeeper(store: TokenStore, serverToken: string, api: InstagramApi, log: { warn(obj: object, msg: string): void; info(msg: string): void }) {
  const fingerprint = createHash("sha256").update(serverToken).digest("hex").slice(0, 32);
  let lastCheck = 0;
  let checking: Promise<void> | null = null;

  async function current(): Promise<string> {
    const stored = await store.token(fingerprint).catch(() => null);
    return stored?.token ?? serverToken;
  }

  async function check(now: number): Promise<void> {
    const stored = await store.token(fingerprint);
    // A token set on the server has no age on record: refresh it at the first check (Meta refuses if it is under a day old).
    const age = stored ? now - Date.parse(stored.refreshedAt) : Infinity;
    if (age < REFRESH_AFTER_MS) return;
    const fresh = await api.refreshToken(stored?.token ?? serverToken);
    await store.setToken(fingerprint, fresh);
    log.info("instagram token refreshed");
  }

  /** Refresh the token when it is due. Never throws: a failure is logged and tried again a day later. */
  function maybeRefresh(now = Date.now()): Promise<void> {
    if (checking || now - lastCheck < CHECK_EVERY_MS) return checking ?? Promise.resolve();
    lastCheck = now;
    checking = check(now)
      .catch((e) => log.warn({ err: String(e) }, "instagram token refresh failed"))
      .finally(() => {
        checking = null;
      });
    return checking;
  }

  return { current, maybeRefresh };
}

export type TokenKeeper = ReturnType<typeof createTokenKeeper>;
