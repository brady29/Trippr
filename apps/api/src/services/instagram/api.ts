/**
 * The Instagram Graph API calls Gadaboo makes (Instagram API with Instagram
 * Login). The access token goes in the Authorization header and is never logged.
 */
export interface InstagramApi {
  /** A text reply to someone who messaged Gadaboo's account (within Meta's 24-hour window). */
  sendMessage(token: string, igsid: string, text: string, options?: { replyTo?: string }): Promise<void>;
  /** The person's username and name; Meta allows it once they've messaged the account. */
  profile(token: string, igsid: string): Promise<{ username: string | null; name: string | null }>;
  /** A new long-lived token for an old one (it must be at least a day old), and how many seconds it lasts (60 days). */
  refreshToken(token: string): Promise<{ token: string; expiresIn: number | null }>;
  /** A photo someone sent (a receipt), as bytes. Only Meta's own media hosts are fetched. Optional so test fakes can leave it out. */
  downloadImage?(url: string): Promise<Buffer>;
}

/** Largest photo Gadaboo downloads to read. */
export const MAX_PHOTO_BYTES = 5_000_000;

/** Redirects followed when downloading a photo. */
const MAX_REDIRECTS = 3;

/** Meta caps a message at 1000 bytes of UTF-8. */
export const MAX_MESSAGE_BYTES = 1000;

/** Shortens text to fit Meta's limit, ending with "…" when cut. */
export function fitMessage(text: string, maxBytes = MAX_MESSAGE_BYTES): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  let out = "";
  for (const ch of text) {
    if (Buffer.byteLength(`${out}${ch}…`, "utf8") > maxBytes) break;
    out += ch;
  }
  return `${out}…`;
}

/** Where Meta serves media sent in a DM. Anything else in a payload is not fetched. */
export function isMetaMediaUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    return ["fbcdn.net", "fbsbx.com", "cdninstagram.com"].some((h) => host === h || host.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

export function createInstagramApi(base = "https://graph.instagram.com/v27.0", fetchImpl: typeof fetch = fetch): InstagramApi {
  const root = base.replace(/\/$/, "");
  // refresh_access_token has no version in its path.
  const unversioned = root.replace(/\/v\d+(\.\d+)?$/, "");

  async function call(url: string, token: string, init: { method?: string; body?: unknown } = {}) {
    const res = await fetchImpl(url, {
      method: init.method ?? "GET",
      headers: { authorization: `Bearer ${token}`, ...(init.body ? { "content-type": "application/json" } : {}) },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json().catch(() => null)) as ({ error?: { message?: string } } & Record<string, unknown>) | null;
    if (!res.ok || !json || json.error) throw new Error(`Instagram ${new URL(url).pathname} failed: ${json?.error?.message ?? res.status}`);
    return json;
  }

  return {
    async sendMessage(token, igsid, text, options = {}) {
      await call(`${root}/me/messages`, token, {
        method: "POST",
        body: { recipient: { id: igsid }, message: { text: fitMessage(text) }, ...(options.replyTo ? { reply_to: { mid: options.replyTo } } : {}) },
      });
    },
    async profile(token, igsid) {
      const json = await call(`${root}/${encodeURIComponent(igsid)}?fields=name,username`, token);
      const s = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
      return { username: s(json.username), name: s(json.name) };
    },
    async refreshToken(token) {
      // Meta documents this one with the token as a query parameter; the error message drops the query, so it isn't logged.
      const json = await call(`${unversioned}/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(token)}`, token);
      if (typeof json.access_token !== "string" || json.access_token.length < 20) throw new Error("Instagram returned no token");
      const expiresIn = typeof json.expires_in === "number" && json.expires_in > 0 ? json.expires_in : null;
      return { token: json.access_token, expiresIn };
    },
    async downloadImage(url) {
      // Meta's attachment links usually redirect to its media servers: follow a few hops, each one checked, so a
      // payload can never send the API anywhere else.
      let at = url;
      let res: Response | null = null;
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        if (!isMetaMediaUrl(at)) throw new Error("Not a Meta media address");
        res = await fetchImpl(at, { signal: AbortSignal.timeout(20_000), redirect: "manual" });
        const next = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
        if (!next) break;
        // Let go of the redirect's own body so its connection goes back to the pool.
        await res.body?.cancel().catch(() => {});
        at = new URL(next, at).toString();
        res = null;
      }
      if (!res) throw new Error("Too many redirects");
      if (!res.ok) throw new Error(`Instagram media download failed: ${res.status}`);
      if (Number(res.headers.get("content-length") ?? 0) > MAX_PHOTO_BYTES) throw new Error("The photo is too large");
      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.length > MAX_PHOTO_BYTES) throw new Error("The photo is too large");
      return bytes;
    },
  };
}
