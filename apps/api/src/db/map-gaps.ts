import { cypher } from "../repositories/queries";
import { optNum } from "../repositories/util";
import type { GraphClient } from "./graph";

/**
 * What on a trip has no exact place on the map, and why (docs/mindtrip-features-spec.md, feature 9). Used by
 * scripts/map-gaps.ts. Reasons:
 *  - city_no_coords: the stop's (or activity's) city has no coordinates;
 *  - no_city: the activity is in no city at all;
 *  - never_looked_up: the activity has no pin and nobody ran "Find places" on it;
 *  - rejected_distance: the lookup found the name, but too far from the city, so it was turned down;
 *  - not_found: the lookup found nothing.
 */
export type GapReason = "city_no_coords" | "no_city" | "never_looked_up" | "rejected_distance" | "not_found";

export const GAP_REASON_TEXT: Record<GapReason, string> = {
  city_no_coords: "city without coordinates",
  no_city: "no city",
  never_looked_up: "never looked up",
  rejected_distance: "lookup rejected for distance",
  not_found: "not found",
};

export interface StopGap {
  kind: "stop";
  routeName: string;
  stopId: string;
  order: number;
  cityCode: string | null;
  cityName: string | null;
  reason: GapReason;
}

export interface ActivityGap {
  kind: "activity";
  id: string;
  title: string;
  cityCode: string | null;
  cityName: string | null;
  /** The routes that plan it. */
  routes: string[];
  reason: GapReason;
  /** True when the map now shows it at its city's centre with an "Approximate" ring (its city has coordinates). */
  approximate: boolean;
}

export interface MapGapsReport {
  tripId: string;
  stops: { total: number; gaps: StopGap[] };
  planned: { total: number; pinned: number; gaps: ActivityGap[] };
}

type StopRow = { routeName: string; stopId: string; stopOrder: unknown; cityCode: string | null; cityName: string | null; lat: unknown; lon: unknown };
type PlannedRow = {
  routeName: string;
  id: string;
  title: string;
  mapsQuery: string | null;
  lat: unknown;
  lon: unknown;
  placeStatus: string | null;
  cityCode: string | null;
  cityName: string | null;
  cityLat: unknown;
  cityLon: unknown;
  countryIso: string | null;
};

const normalise = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const pinned = (lat: unknown, lon: unknown) => optNum(lat) != null && optNum(lon) != null;

/** The search texts "Find places" tries for an activity, as the geocoder cache keys end (places/service.ts). */
export function lookupSuffixes(a: Pick<PlannedRow, "title" | "mapsQuery" | "cityName" | "countryIso">): string[] {
  const texts = [a.mapsQuery?.trim(), a.cityName ? `${a.title}, ${a.cityName}` : null].filter((t): t is string => Boolean(t));
  return [...new Set(texts.map((t) => `|${a.countryIso ?? ""}|${normalise(t)}`))];
}

/** Sorts stops and planned activities into what is pinned and what is not, and why not. */
export function classifyGaps(tripId: string, stops: StopRow[], planned: PlannedRow[], foundSuffixes: Set<string>): MapGapsReport {
  const stopGaps: StopGap[] = stops
    .filter((s) => !pinned(s.lat, s.lon))
    .map((s) => ({
      kind: "stop",
      routeName: s.routeName,
      stopId: s.stopId,
      order: optNum(s.stopOrder) ?? 0,
      cityCode: s.cityCode ?? null,
      cityName: s.cityName ?? null,
      reason: "city_no_coords",
    }));

  const byId = new Map<string, { row: PlannedRow; routes: Set<string> }>();
  for (const r of planned) {
    const had = byId.get(r.id);
    if (had) had.routes.add(r.routeName);
    else byId.set(r.id, { row: r, routes: new Set([r.routeName]) });
  }
  const gaps: ActivityGap[] = [];
  let pinnedCount = 0;
  for (const { row, routes } of byId.values()) {
    if (pinned(row.lat, row.lon)) {
      pinnedCount++;
      continue;
    }
    const cityPinned = pinned(row.cityLat, row.cityLon);
    let reason: GapReason;
    if (!row.cityCode) reason = "no_city";
    else if (!cityPinned) reason = "city_no_coords";
    else if (row.placeStatus === "not_found") reason = lookupSuffixes(row).some((s) => foundSuffixes.has(s)) ? "rejected_distance" : "not_found";
    else reason = "never_looked_up";
    gaps.push({
      kind: "activity",
      id: row.id,
      title: row.title,
      cityCode: row.cityCode ?? null,
      cityName: row.cityName ?? null,
      routes: [...routes].sort(),
      reason,
      approximate: Boolean(row.cityCode) && cityPinned,
    });
  }
  gaps.sort((a, b) => a.reason.localeCompare(b.reason) || (a.cityName ?? "").localeCompare(b.cityName ?? "") || a.title.localeCompare(b.title));
  return { tripId, stops: { total: stops.length, gaps: stopGaps }, planned: { total: byId.size, pinned: pinnedCount, gaps } };
}

export async function mapGaps(db: GraphClient, tripId: string): Promise<MapGapsReport> {
  const read = { readOnly: true };
  const q = (name: string) => cypher(name, db.dialect);
  const [stops, planned] = await Promise.all([
    db.query<StopRow>(q("map/gaps-stops"), { tripId }, read),
    db.query<PlannedRow>(q("map/gaps-planned"), { tripId }, read),
  ]);
  const suffixes = [...new Set(planned.filter((p) => p.placeStatus === "not_found").flatMap(lookupSuffixes))];
  const found = suffixes.length
    ? await db.query<{ suffix: string }>(q("map/gaps-geocache"), { suffixes }, read)
    : [];
  return classifyGaps(tripId, stops, planned, new Set(found.map((f) => f.suffix)));
}

/** The report as plain text, one line per gap, grouped by reason. */
export function formatGaps(report: MapGapsReport): string {
  const lines: string[] = [`Map gaps for trip ${report.tripId}`, ""];
  lines.push(`Stops: ${report.stops.total}, not on the map: ${report.stops.gaps.length}`);
  for (const g of report.stops.gaps) lines.push(`  - ${g.routeName}, stop ${g.order + 1}: ${g.cityName ?? "?"} (${g.cityCode ?? "?"}): ${GAP_REASON_TEXT[g.reason]}`);
  lines.push("");
  lines.push(`Planned activities: ${report.planned.total}, with a pin: ${report.planned.pinned}, without: ${report.planned.gaps.length}`);
  const reasons = [...new Set(report.planned.gaps.map((g) => g.reason))];
  for (const reason of reasons) {
    const list = report.planned.gaps.filter((g) => g.reason === reason);
    lines.push(`  ${GAP_REASON_TEXT[reason]}: ${list.length}`);
    for (const g of list) {
      lines.push(`    - ${g.title} (${g.cityName ?? "no city"})${g.approximate ? ", shown approximately at the city centre" : ""}`);
    }
  }
  return lines.join("\n");
}
