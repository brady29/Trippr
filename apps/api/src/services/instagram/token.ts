import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { StoredToken } from "../../repositories/instagram";
import type { InstagramApi } from "./api";

interface TokenStore {
  token(fingerprint: string): Promise<StoredToken | null>;
  setToken(fingerprint: string, token: string, expiresAt: string | null): Promise<void>;
}

/** Refresh once the token in use is this old; Meta's long-lived tokens last 60 days. */
const REFRESH_AFTER_MS = 7 * 24 * 3600_000;
/** Look at most this often, per API instance. */
const CHECK_EVERY_MS = 24 * 3600_000;
/** A stored token this close to running out is not used. */
const EXPIRY_MARGIN_MS = 3600_000;

/**
 * The stored token is encrypted with a key made from the Instagram app secret
 * (which lives in Secret Manager, not the graph), so a backup or an export of
 * the graph holds nothing usable on its own. AES-256-GCM: "v1." then the IV,
 * the tag and the ciphertext, base64url.
 */
function keyFrom(appSecret: string): Buffer {
  return createHash("sha256").update(`trippr instagram token\0${appSecret}`).digest();
}

export function sealToken(token: string, appSecret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFrom(appSecret), iv);
  const body = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return `v1.${Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url")}`;
}

/** The token, or null when it can't be opened (another app secret, or not sealed by this code). */
export function openToken(sealed: string, appSecret: string): string | null {
  if (!sealed.startsWith("v1.")) return null;
  try {
    const raw = Buffer.from(sealed.slice(3), "base64url");
    const decipher = createDecipheriv("aes-256-gcm", keyFrom(appSecret), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/**
 * The Instagram access token to use. It starts as the one set on the server
 * (INSTAGRAM_ACCESS_TOKEN); once a week it is swapped for a fresh one, which
 * is kept (encrypted) in the graph so every instance and restart uses it.
 * Setting a new token on the server wins over a stored one, and a stored one
 * that has run out (say, brought back by restoring an old backup) is ignored.
 * It is checked when the API starts and when a message arrives, so a token
 * only lapses if nobody uses Gadaboo at all for the token's 60 days.
 */
export function createTokenKeeper(
  store: TokenStore,
  serverToken: string,
  appSecret: string,
  api: InstagramApi,
  log: { warn(obj: object, msg: string): void; info(msg: string): void },
) {
  const fingerprint = createHash("sha256").update(serverToken).digest("hex").slice(0, 32);
  let lastCheck = 0;
  let checking: Promise<void> | null = null;
  let warnedUnopened = false;

  /** The stored token if it can be used now: opens with this app secret and hasn't run out. */
  async function usable(now: number): Promise<(StoredToken & { plain: string }) | null> {
    const stored = await store.token(fingerprint);
    if (!stored) return null;
    if (stored.expiresAt && Date.parse(stored.expiresAt) - EXPIRY_MARGIN_MS <= now) return null;
    const plain = openToken(stored.token, appSecret);
    if (!plain && !warnedUnopened) {
      warnedUnopened = true;
      log.warn({}, "instagram: the stored token can't be opened with this app secret (was the secret changed?); using INSTAGRAM_ACCESS_TOKEN, so set a fresh one there");
    }
    return plain ? { ...stored, plain } : null;
  }

  async function current(now = Date.now()): Promise<string> {
    const stored = await usable(now).catch(() => null);
    return stored?.plain ?? serverToken;
  }

  async function check(now: number): Promise<void> {
    const stored = await usable(now);
    // A token set on the server has no age on record: refresh it at the first check (Meta refuses if it is under a day old).
    const age = stored ? now - Date.parse(stored.refreshedAt) : Infinity;
    if (age < REFRESH_AFTER_MS) return;
    const fresh = await api.refreshToken(stored?.plain ?? serverToken);
    const expiresAt = fresh.expiresIn ? new Date(now + fresh.expiresIn * 1000).toISOString() : null;
    await store.setToken(fingerprint, sealToken(fresh.token, appSecret), expiresAt);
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
