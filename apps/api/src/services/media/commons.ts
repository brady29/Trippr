import type { MediaItem } from "@gadaboo/contracts";
import { plainCredit, rankNearbyFiles, usableCommonsFile, type CommonsFile } from "@gadaboo/rules";

/**
 * Wikidata and Wikimedia Commons, read through their public APIs (no key;
 * Wikimedia asks for a User-Agent that names the app). Every file on Commons
 * is freely licensed; the card shows the author and licence each one needs.
 */

const WIKIDATA = "https://www.wikidata.org/w/api.php";
const COMMONS = "https://commons.wikimedia.org/w/api.php";
const THUMB_WIDTH = 960;

export interface CommonsDeps {
  fetchImpl: typeof fetch;
  userAgent: string;
  timeoutMs?: number;
}

async function getJson(deps: CommonsDeps, base: string, params: Record<string, string>): Promise<unknown> {
  const url = `${base}?${new URLSearchParams({ format: "json", formatversion: "2", ...params })}`;
  const res = await deps.fetchImpl(url, { headers: { "user-agent": deps.userAgent, accept: "application/json" }, signal: AbortSignal.timeout(deps.timeoutMs ?? 5000) });
  if (!res.ok) throw new Error(`${new URL(base).hostname} answered ${res.status}`);
  return res.json();
}

/** The photo (P18) and video (P10) file names Wikidata lists for an item. */
export function parseWikidataFiles(body: unknown, qid: string): { images: string[]; videos: string[] } {
  const entity = (body as { entities?: Record<string, { claims?: Record<string, { mainsnak?: { datavalue?: { value?: unknown } } }[]> }> })?.entities?.[qid];
  const files = (prop: string) =>
    (entity?.claims?.[prop] ?? [])
      .map((c) => c.mainsnak?.datavalue?.value)
      .filter((v): v is string => typeof v === "string" && v.length > 0)
      .slice(0, 2);
  return { images: files("P18"), videos: files("P10").slice(0, 1) };
}

export async function wikidataFiles(deps: CommonsDeps, qid: string): Promise<{ images: string[]; videos: string[] }> {
  if (!/^Q\d+$/.test(qid)) return { images: [], videos: [] };
  return parseWikidataFiles(await getJson(deps, WIKIDATA, { action: "wbgetentities", ids: qid, props: "claims" }), qid);
}

interface ImageInfo {
  url?: string;
  descriptionurl?: string;
  thumburl?: string;
  thumbwidth?: number;
  thumbheight?: number;
  width?: number;
  height?: number;
  mime?: string;
  extmetadata?: Record<string, { value?: string }>;
}

interface CommonsPage {
  title?: string;
  /** Position in a search's results (generator=search). */
  index?: number;
  missing?: boolean;
  imageinfo?: ImageInfo[];
  coordinates?: { dist?: number }[];
}

export type CommonsHit = CommonsFile & { info: ImageInfo };

/** Pages of a Commons query as files with their image info; missing pages and pages without info are left out. */
export function parseCommonsPages(body: unknown): CommonsHit[] {
  const pages = [...((body as { query?: { pages?: CommonsPage[] } })?.query?.pages ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  return pages.flatMap((p) => {
    const info = p.imageinfo?.[0];
    if (p.missing || !p.title || !info?.url) return [];
    return [{ title: p.title, mime: info.mime ?? "", width: info.width ?? 0, height: info.height ?? 0, distanceM: p.coordinates?.[0]?.dist ?? null, info }];
  });
}

const INFO = { prop: "imageinfo", iiprop: "url|size|mime|extmetadata", iiurlwidth: String(THUMB_WIDTH), iiextmetadatafilter: "Artist|LicenseShortName|LicenseUrl" };

/** Image info for named files ("Senso-ji.jpg" or "File:Senso-ji.jpg"). */
export async function commonsFiles(deps: CommonsDeps, names: string[]): Promise<CommonsHit[]> {
  if (!names.length) return [];
  const titles = names.map((n) => (n.startsWith("File:") ? n : `File:${n}`)).join("|");
  return parseCommonsPages(await getJson(deps, COMMONS, { action: "query", titles, ...INFO }));
}

/** Files taken within `radiusM` of a point, with their distance. */
export async function commonsNear(deps: CommonsDeps, lat: number, lon: number, radiusM: number): Promise<CommonsHit[]> {
  const point = `${lat.toFixed(5)}|${lon.toFixed(5)}`;
  return parseCommonsPages(
    await getJson(deps, COMMONS, {
      action: "query",
      generator: "geosearch",
      ggscoord: point,
      ggsradius: String(Math.min(10_000, Math.max(10, Math.round(radiusM)))),
      ggsnamespace: "6",
      ggslimit: "30",
      ...INFO,
      prop: "imageinfo|coordinates",
      coprop: "dist",
      codistancefrompoint: point,
    }),
  );
}

/** Photos whose page matches a search ("Chongqing hot pot"), best match first. */
export async function commonsSearch(deps: CommonsDeps, text: string, limit = 12): Promise<CommonsHit[]> {
  return parseCommonsPages(
    await getJson(deps, COMMONS, {
      action: "query",
      generator: "search",
      gsrsearch: `${text} filetype:bitmap`,
      gsrnamespace: "6",
      gsrlimit: String(limit),
      ...INFO,
    }),
  );
}

/** A Commons file as a card item, with its credit; null when it isn't a photo or clip worth showing. */
export function toMediaItem(hit: CommonsHit): MediaItem | null {
  const kind = usableCommonsFile(hit);
  if (!kind) return null;
  const meta = hit.info.extmetadata ?? {};
  const credit = {
    author: plainCredit(meta.Artist?.value),
    licence: plainCredit(meta.LicenseShortName?.value, 40),
    licenceUrl: meta.LicenseUrl?.value && /^https?:\/\//.test(meta.LicenseUrl.value) ? meta.LicenseUrl.value : null,
    sourceUrl: hit.info.descriptionurl ?? `https://commons.wikimedia.org/wiki/${encodeURIComponent(hit.title.replace(/ /g, "_"))}`,
    source: "Wikimedia Commons",
  };
  if (kind === "video") return { kind: "video", url: hit.info.url!, poster: hit.info.thumburl ?? null, credit };
  return { kind: "image", url: hit.info.thumburl ?? hit.info.url!, width: hit.info.thumbwidth ?? hit.width ?? null, height: hit.info.thumbheight ?? hit.height ?? null, credit };
}

export { rankNearbyFiles };
