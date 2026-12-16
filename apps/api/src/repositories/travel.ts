import type { MatrixLink } from "@gadaboo/rules";
import type { GraphClient } from "../db/graph";
import { cypher } from "./queries";
import { num, optNum, str } from "./util";

/** A city as the Leg estimate sees it: where it is, its country, and the airports and stations that serve it. */
export interface StoredPlace {
  code: string;
  name: string;
  lat: number;
  lon: number;
  countryIso: string;
  /** Its own hubs and the ones that serve it; empty when none is on record. */
  hubs: { kind: string; stationKind: string | null }[];
}

/** A stored Link between two cities: one direction, one mode. */
export interface StoredLink extends MatrixLink {
  minutes: number | null;
  costCad: number | null;
  source: string | null;
  note: string | null;
}

/** A snapshotted flight fare between two airports for one departure day. */
export interface StoredFare {
  origin: string;
  destination: string;
  departDate: string;
  snapshotDate: string;
  priceCad: number;
  /** A sample fare (not a real price). */
  sample: boolean;
}

export interface FareQuery {
  origins: string[];
  destinations: string[];
  /** Departures from this day... */
  earliest: string;
  /** ...to this day. */
  latest: string;
  /** Snapshots taken on or after this day. */
  freshSince: string;
}

type PlaceRow = Omit<StoredPlace, "hubs"> & { hubs: ({ kind: string | null; stationKind: string | null } | null)[] | null };
type LinkRow = { from: string; to: string; mode: string; minutes: unknown; costCad: unknown; source: unknown; note: unknown };
type FareRow = { origin: string; destination: string; departDate: string; snapshotDate: string; priceCad: unknown; sample: boolean | null };

/** What Gadaboo knows about getting between cities: the places, the stored Links, the airports and the Live fares. */
export function travelRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  const read = { readOnly: true };
  return {
    /** The cities among `codes` that exist, with their hubs. */
    async places(codes: string[]): Promise<StoredPlace[]> {
      if (!codes.length) return [];
      const rows = await db.query<PlaceRow>(q("travel/facts"), { codes }, read);
      return rows.map((r) => ({
        code: String(r.code),
        name: String(r.name),
        lat: num(r.lat),
        lon: num(r.lon),
        countryIso: String(r.countryIso),
        // A missing OPTIONAL MATCH comes back as a map of nulls.
        hubs: (r.hubs ?? []).flatMap((h) => (h?.kind ? [{ kind: String(h.kind), stationKind: str(h.stationKind) }] : [])),
      }));
    },

    /** The stored Links between any two of `codes`, each direction and mode its own. */
    async links(codes: string[]): Promise<StoredLink[]> {
      if (!codes.length) return [];
      const rows = await db.query<LinkRow>(q("travel/matrix-links"), { codes }, read);
      return rows.map((l) => ({
        from: String(l.from),
        to: String(l.to),
        mode: String(l.mode),
        minutes: optNum(l.minutes),
        costCad: optNum(l.costCad),
        source: str(l.source),
        note: str(l.note),
      }));
    },

    /** The airports (upper-case codes) serving each of `codes` that has any, by city code. */
    async airports(codes: string[]): Promise<Map<string, string[]>> {
      if (!codes.length) return new Map();
      const rows = await db.query<{ code: string; airports: unknown[] | null }>(q("travel/airports"), { codes }, read);
      return new Map(rows.map((r) => [String(r.code), (r.airports ?? []).map((a) => String(a).toUpperCase())]));
    },

    /** Priced fares snapshotted since `freshSince` between the airports, departing from `earliest` to `latest`. */
    async fares(query: FareQuery): Promise<StoredFare[]> {
      if (!query.origins.length || !query.destinations.length) return [];
      const rows = await db.query<FareRow>(q("flights/fares"), { ...query }, read);
      return rows
        .filter((r) => r.priceCad != null)
        .map((r) => ({
          origin: String(r.origin),
          destination: String(r.destination),
          departDate: String(r.departDate),
          snapshotDate: String(r.snapshotDate),
          priceCad: num(r.priceCad),
          sample: r.sample === true,
        }));
    },
  };
}

export type TravelRepository = ReturnType<typeof travelRepository>;
