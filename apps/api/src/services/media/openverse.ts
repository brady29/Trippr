import type { MediaItem } from "@gadaboo/contracts";
import { mentionsPlace } from "@gadaboo/rules";

/**
 * Openverse (openverse.org, run by WordPress): one search over openly licensed photos from Flickr and other
 * collections. It fills cards that Wikimedia has little for: restaurants, markets, streets, dishes. No key is needed
 * (anonymous use is limited per address, 100 searches a minute and 1,000 a day when this was written); with a
 * registered client id and secret the limits are the app's own.
 *
 * Only licences that let the photo be shown with credit are asked for, and never "no derivatives" ones: a card crops
 * the photo to fit. Photos are shown from where they are hosted (Flickr), linked to their own page as Flickr asks.
 */

const API = "https://api.openverse.org/v1";
/** Everything Creative Commons except the "no derivatives" licences, plus public-domain marks. */
const LICENCES = "by,by-sa,cc0,pdm,by-nc,by-nc-sa";
const PAGE_SIZE = 20;

export interface OpenverseDeps {
  fetchImpl: typeof fetch;
  userAgent: string;
  timeoutMs?: number;
  /** A registered application's id and secret (https://api.openverse.org/v1/#tag/auth); without them, anonymous. */
  clientId?: string | null;
  clientSecret?: string | null;
  now?: () => number;
}

/** Openverse said to slow down. The caller skips it for a while; the place is looked up again later. */
export class OpenverseBusyError extends Error {
  constructor(readonly retryAfterSec: number | null) {
    super("Openverse rate limit reached");
    this.name = "OpenverseBusyError";
  }
}

export interface OpenverseHit {
  title: string;
  url: string;
  landingUrl: string;
  creator: string | null;
  licence: string;
  licenceVersion: string | null;
  licenceUrl: string | null;
  source: string;
  width: number;
  height: number;
  tags: string[];
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const httpUrl = (v: unknown): string | null => {
  const s = str(v);
  return s && /^https:\/\//.test(s) ? s : null;
};

/** The photos in a search answer; ones without an address, a page to credit or a size are left out. */
export function parseOpenverse(body: unknown): OpenverseHit[] {
  const results = (body as { results?: unknown })?.results;
  if (!Array.isArray(results)) return [];
  return results.flatMap((raw): OpenverseHit[] => {
    const r = raw as Record<string, unknown>;
    const url = httpUrl(r.url);
    const landingUrl = httpUrl(r.foreign_landing_url);
    const licence = str(r.license)?.toLowerCase();
    if (!url || !landingUrl || !licence || r.mature === true) return [];
    const tags = Array.isArray(r.tags) ? r.tags.map((t) => str((t as { name?: unknown })?.name)).filter((t): t is string => Boolean(t)) : [];
    return [
      {
        title: str(r.title) ?? "",
        url,
        landingUrl,
        creator: str(r.creator),
        licence,
        licenceVersion: str(r.license_version),
        licenceUrl: httpUrl(r.license_url),
        source: str(r.source) ?? str(r.provider) ?? "openverse",
        width: Number(r.width) || 0,
        height: Number(r.height) || 0,
        tags,
      },
    ];
  });
}

/** "by-nc-sa" and "2.0" as people write it: "CC BY-NC-SA 2.0". */
export function licenceName(licence: string, version: string | null): string {
  if (licence === "pdm") return "Public domain";
  if (licence === "cc0") return `CC0${version ? ` ${version}` : ""}`;
  return `CC ${licence.toUpperCase()}${version ? ` ${version}` : ""}`;
}

const SOURCE_NAMES: Record<string, string> = { flickr: "Flickr", wikimedia: "Wikimedia Commons", stocksnap: "StockSnap", rawpixel: "rawpixel", nasa: "NASA", smithsonian: "Smithsonian" };
const ALLOWED = new Set(LICENCES.split(","));

/**
 * The photos worth a card: about the place (its key words are in the title, or in the title and tags together), a
 * licence that allows it, big enough, not a panorama strip, and one per photographer's burst (same title, same person).
 */
export function pickOpenverse(hits: readonly OpenverseHit[], keywords: string[], max: number): OpenverseHit[] {
  const seen = new Set<string>();
  const out: OpenverseHit[] = [];
  // Ones that name the place in the title come before ones that only do with their tags.
  const scored = hits
    .map((h, i) => ({ h, i, inTitle: mentionsPlace(h.title, keywords), inAll: mentionsPlace(`${h.title} ${h.tags.join(" ")}`, keywords) }))
    .filter((s) => s.inAll && ALLOWED.has(s.h.licence) && s.h.width >= 640 && s.h.height >= 400 && s.h.width / s.h.height < 3)
    .sort((a, b) => Number(b.inTitle) - Number(a.inTitle) || a.i - b.i);
  for (const { h } of scored) {
    const burst = `${h.creator ?? ""}|${h.title.toLowerCase().replace(/[\d\s()_-]+$/, "")}`;
    if (seen.has(burst)) continue;
    seen.add(burst);
    out.push(h);
    if (out.length >= max) break;
  }
  return out;
}

export function openverseItem(hit: OpenverseHit): MediaItem {
  return {
    kind: "image",
    url: hit.url,
    width: hit.width || null,
    height: hit.height || null,
    credit: {
      author: hit.creator ? (hit.creator.length > 80 ? `${hit.creator.slice(0, 79)}…` : hit.creator) : null,
      licence: licenceName(hit.licence, hit.licenceVersion),
      licenceUrl: hit.licenceUrl,
      sourceUrl: hit.landingUrl,
      source: SOURCE_NAMES[hit.source] ?? hit.source,
    },
  };
}

/** One search client: it keeps the sign-in token (when there are credentials) and backs off after a "slow down". */
export function createOpenverse(deps: OpenverseDeps) {
  const now = deps.now ?? Date.now;
  let token: { value: string; until: number } | null = null;
  let quietUntil = 0;

  async function bearer(): Promise<string | null> {
    if (!deps.clientId || !deps.clientSecret) return null;
    if (token && token.until > now() + 60_000) return token.value;
    const res = await deps.fetchImpl(`${API}/auth_tokens/token/`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": deps.userAgent, accept: "application/json" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: deps.clientId, client_secret: deps.clientSecret }).toString(),
      signal: AbortSignal.timeout(deps.timeoutMs ?? 5000),
    });
    if (!res.ok) throw new Error(`Openverse sign-in answered ${res.status}`);
    const body = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!body.access_token) throw new Error("Openverse sign-in gave no token");
    token = { value: body.access_token, until: now() + (Number(body.expires_in) || 3600) * 1000 };
    return token.value;
  }

  /** Photos matching the words, best match first. Wikimedia's own are left out: Commons is searched directly. */
  async function search(text: string): Promise<OpenverseHit[]> {
    if (now() < quietUntil) throw new OpenverseBusyError(Math.ceil((quietUntil - now()) / 1000));
    const auth = await bearer();
    const params = new URLSearchParams({ q: text, license: LICENCES, excluded_source: "wikimedia", category: "photograph", page_size: String(PAGE_SIZE) });
    const res = await deps.fetchImpl(`${API}/images/?${params}`, {
      headers: { "user-agent": deps.userAgent, accept: "application/json", ...(auth ? { authorization: `Bearer ${auth}` } : {}) },
      signal: AbortSignal.timeout(deps.timeoutMs ?? 6000),
    });
    if (res.status === 429) {
      const wait = Number(res.headers.get("retry-after")) || 600;
      quietUntil = now() + Math.min(wait, 3600) * 1000;
      throw new OpenverseBusyError(wait);
    }
    if (res.status === 401 && auth) token = null;
    if (!res.ok) throw new Error(`api.openverse.org answered ${res.status}`);
    return parseOpenverse(await res.json());
  }

  return { search };
}

export type Openverse = ReturnType<typeof createOpenverse>;
