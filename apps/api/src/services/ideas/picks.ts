import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CATALOGUE_ID_PREFIX } from "@gadaboo/rules";
import type { PlaceRow } from "../../repositories/catalogue";
import type { KnownPlace } from "../../repositories/ideas";
import { CATEGORY_TAG } from "./classes";

/**
 * Picks (docs/picks.md): a curated starting list of things to do for each of Gadaboo's cities, kept in
 * seed/picks/<CITY>.json. The text was written by an AI model, so every summary is labelled as such; the pins were
 * checked against Overture Maps where the place was found (`verified`).
 */

export interface Pick {
  id: string;
  title: string;
  nameLocal?: string;
  category: string;
  summary: string;
  durationMin: number;
  bestTime: string;
  indoor: boolean;
  priceLevel: string;
  goodFor: string[];
  costCad?: number;
  mapsQuery: string;
  lat: number;
  lon: number;
  dayTrip?: boolean;
  verified?: { source: "overture"; id: string; name?: string; distanceM?: number; score?: number } | null;
}

export const PICKS_SOURCE = "picks";
export const PICKS_AI_LABEL = "Picked and written by AI for Gadaboo's starter list; check details before you go";
const PICKS_LICENCE = "MIT";
const OVERTURE_LICENCE = "CDLA-Permissive-2.0";

const short = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 8);

/** Activity id of a pick in one trip: per trip, since each trip keeps its own ideas and votes. */
export const pickActivityId = (tripId: string, pickId: string) => `${CATALOGUE_ID_PREFIX}${pickId}-${short(tripId)}`;

/** Folds a name for "is this the same place": no accents, case or punctuation. */
export const foldTitle = (s: string | null | undefined) =>
  (s ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/**
 * The picks for each city, read once from `<seedDir>/picks/`. An empty list when the folder isn't there (a build
 * without the seed). A file that can't be read is skipped, so one bad file never stops the others.
 */
export function loadPicks(seedDir: string | null): (cityCode: string) => Pick[] {
  let byCity: Map<string, Pick[]> | null = null;
  return (cityCode) => {
    if (!byCity) {
      byCity = new Map();
      const dir = seedDir ? join(seedDir, "picks") : null;
      if (dir && existsSync(dir)) {
        for (const file of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
          try {
            const doc = JSON.parse(readFileSync(join(dir, file), "utf8")) as { city?: string; picks?: Pick[] };
            if (doc.city && Array.isArray(doc.picks)) byCity.set(doc.city, doc.picks.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon)));
          } catch {
            // Checked by seed/validate-seed.mjs in CI; at run time a broken file just has no picks.
          }
        }
      }
    }
    return byCity.get(cityCode.toUpperCase()) ?? [];
  };
}

/** Metres between two points. */
export function metresBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

/** Whether a place the trip already has is this pick: the same name or Maps query, or a pin within 40 m. */
export function samePlace(pick: Pick, known: KnownPlace): boolean {
  const names = new Set([foldTitle(pick.title), foldTitle(pick.nameLocal), foldTitle(pick.mapsQuery)].filter(Boolean));
  if (names.has(foldTitle(known.title)) || (known.mapsQuery && names.has(foldTitle(known.mapsQuery)))) return true;
  return known.lat != null && known.lon != null && metresBetween(pick, { lat: known.lat, lon: known.lon }) < 40;
}

/** A city's picks as catalogue rows for one trip, ranked in the order they were written. */
export function pickRows(tripId: string, cityCode: string, picks: Pick[], now: string): PlaceRow[] {
  return picks.map((p, i) => {
    const id = pickActivityId(tripId, p.id);
    const sources = [
      { source: PICKS_SOURCE, sourceId: p.id, licence: PICKS_LICENCE },
      ...(p.verified ? [{ source: "overture", sourceId: p.verified.id, licence: OVERTURE_LICENCE }] : []),
    ];
    return {
      id,
      activityId: id,
      catalogueId: id,
      cityCode,
      title: p.title,
      category: p.category,
      tag: CATEGORY_TAG[p.category] ?? "other",
      score: Math.round((1 - i / Math.max(1, picks.length)) * 1000) / 1000,
      rank: i + 1,
      nSources: sources.length,
      lat: p.lat,
      lon: p.lon,
      address: null,
      website: null,
      phone: null,
      openingHours: null,
      nameLocal: p.nameLocal ?? null,
      wikidataQid: null,
      sources: JSON.stringify(sources),
      sourceKeys: sources.map((s) => `${s.source}:${s.sourceId}`),
      sourceIds: sources.map((s) => s.sourceId),
      contentHash: short(JSON.stringify(p)),
      bundleDate: now.slice(0, 10),
      now,
      enriched: true,
      summary: p.summary,
      summaryAi: true,
      aiLabel: PICKS_AI_LABEL,
      enrichTags: [p.category],
      durationMin: p.durationMin,
      bestTime: p.bestTime,
      indoor: p.indoor,
      priceLevel: p.priceLevel,
      goodFor: p.goodFor.length ? p.goodFor : null,
      displayName: null,
      genericName: false,
      enrichModel: null,
      enrichPromptVersion: "picks-v1",
      enrichedAt: now,
      cover: null,
    };
  });
}
