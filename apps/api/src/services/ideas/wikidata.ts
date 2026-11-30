import { CATEGORY_TAG, WIKIDATA_CLASSES } from "./classes";

/**
 * Sights near a city from Wikidata's public query service (CC0, no key; a
 * User-Agent naming the app, as its policy asks). The places with the most
 * Wikipedia articles come first: a fair measure of what visitors know a city for.
 */

export interface Sight {
  qid: string;
  title: string;
  description: string | null;
  category: string;
  tag: string;
  lat: number;
  lon: number;
  /** How many Wikipedia and other Wikimedia sites have a page on it. */
  sitelinks: number;
  website: string | null;
  /** Its English Wikipedia article, when there is one. */
  article: string | null;
}

export interface WikidataDeps {
  fetchImpl: typeof fetch;
  userAgent: string;
  timeoutMs?: number;
  endpoint?: string;
}

const ENDPOINT = "https://query.wikidata.org/sparql";
const CLASS_RANK = new Map(WIKIDATA_CLASSES.map(([qid], i) => [qid, i]));
const CLASS_CATEGORY = new Map(WIKIDATA_CLASSES);

/** The SPARQL for places of the listed classes within `radiusKm` of a point, best known first. */
export function sightsQuery(lat: number, lon: number, radiusKm: number, minSitelinks: number, lang: string | null): string {
  const classes = WIKIDATA_CLASSES.map(([qid]) => `wd:${qid}`).join(" ");
  const langs = ["en", ...(lang && lang !== "en" ? [lang] : []), "mul"].join(",");
  return `SELECT ?item ?itemLabel ?itemDescription ?class ?coord ?links ?website ?article WHERE {
  SERVICE wikibase:around {
    ?item wdt:P625 ?coord .
    bd:serviceParam wikibase:center "Point(${lon.toFixed(5)} ${lat.toFixed(5)})"^^geo:wktLiteral .
    bd:serviceParam wikibase:radius "${radiusKm}" .
  }
  VALUES ?class { ${classes} }
  ?item wdt:P31 ?class ;
        wikibase:sitelinks ?links .
  FILTER(?links >= ${minSitelinks})
  OPTIONAL { ?item wdt:P856 ?website . }
  OPTIONAL { ?article schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "${langs}" . }
}
ORDER BY DESC(?links)
LIMIT 300`;
}

type Binding = Record<string, { value: string } | undefined>;

const POINT = /Point\(\s*(-?[\d.]+)\s+(-?[\d.]+)\s*\)/;

/** One sight per item from the query's rows: its best class decides the category; unlabelled items are dropped. */
export function parseSights(body: unknown): Sight[] {
  const rows = ((body as { results?: { bindings?: Binding[] } })?.results?.bindings ?? []) as Binding[];
  const byItem = new Map<string, Sight & { classRank: number }>();
  for (const r of rows) {
    const qid = r.item?.value.split("/").pop();
    const cls = r.class?.value.split("/").pop();
    const point = r.coord?.value.match(POINT);
    const title = r.itemLabel?.value?.trim();
    if (!qid || !cls || !point || !title || /^Q\d+$/.test(title)) continue;
    const category = CLASS_CATEGORY.get(cls);
    if (!category) continue;
    const classRank = CLASS_RANK.get(cls) ?? 999;
    const seen = byItem.get(qid);
    if (seen && seen.classRank <= classRank) continue;
    const description = r.itemDescription?.value?.trim() || null;
    byItem.set(qid, {
      qid,
      title,
      description: description ? description[0]!.toUpperCase() + description.slice(1) : null,
      category,
      tag: CATEGORY_TAG[category] ?? "other",
      lon: Number(point[1]),
      lat: Number(point[2]),
      sitelinks: Number(r.links?.value ?? 0),
      website: seen?.website ?? r.website?.value ?? null,
      article: seen?.article ?? r.article?.value ?? null,
      classRank,
    });
  }
  return [...byItem.values()].map(({ classRank: _rank, ...s }) => s).sort((a, b) => b.sitelinks - a.sitelinks);
}

/**
 * The ones to keep: the best known first, but no more than `perCategory` of
 * any one kind (a city of churches still gets its parks and museums), and
 * none sharing a name with one already kept.
 */
export function pickSights(sights: Sight[], max = 30, perCategory = 6): Sight[] {
  const out: Sight[] = [];
  const perCat = new Map<string, number>();
  const names = new Set<string>();
  for (const s of sights) {
    const name = s.title.toLowerCase();
    if (names.has(name) || (perCat.get(s.category) ?? 0) >= perCategory) continue;
    out.push(s);
    names.add(name);
    perCat.set(s.category, (perCat.get(s.category) ?? 0) + 1);
    if (out.length >= max) break;
  }
  return out;
}

/** How far around the centre to look: further for big cities. */
export function radiusFor(population: number | null | undefined): number {
  const p = population ?? 0;
  if (p >= 5_000_000) return 30;
  if (p >= 1_000_000) return 20;
  if (p >= 200_000) return 12;
  return 8;
}

export async function sightsNear(deps: WikidataDeps, at: { lat: number; lon: number; population?: number | null; lang?: string | null }): Promise<Sight[]> {
  // Smaller places have fewer well-known sights, so they need fewer articles to count.
  const minLinks = (at.population ?? 0) >= 1_000_000 ? 4 : 2;
  const query = sightsQuery(at.lat, at.lon, radiusFor(at.population), minLinks, at.lang ?? null);
  const res = await deps.fetchImpl(`${deps.endpoint ?? ENDPOINT}?format=json&query=${encodeURIComponent(query)}`, {
    headers: { accept: "application/sparql-results+json", "user-agent": deps.userAgent },
    signal: AbortSignal.timeout(deps.timeoutMs ?? 25_000),
  });
  if (!res.ok) throw new Error(`Wikidata query service answered ${res.status}`);
  return parseSights(await res.json());
}
