import type { GraphClient } from "../db/graph";
import { nowIso } from "../ids";
import { cypher } from "./queries";
import { num } from "./util";

export interface CountryCity {
  code: string;
  name: string;
  lat: number;
  lon: number;
  population: number | null;
  countryIso: string;
  countryName: string;
  ideas: number;
}

export interface StoredSetup {
  /** JSON: TripSetupAnswers. */
  answers: string | null;
  state: string | null;
  /** JSON: TripSetupResult. */
  result: string | null;
  error: string | null;
}

/** Trip setup's answers, state and last result, kept on the Trip node. */
export function setupRepository(db: GraphClient) {
  const q = (name: string) => cypher(name, db.dialect);
  const read = { readOnly: true };
  return {
    /** The biggest cities of each country, with how many ideas trips have there. */
    async countryCities(isos: string[], perCountry = 12): Promise<CountryCity[]> {
      const rows = await db.query<CountryCity>(q("setup/country-cities"), { isos, perCountry }, read);
      return rows.map((r) => ({ ...r, lat: num(r.lat), lon: num(r.lon), population: r.population == null ? null : num(r.population), ideas: num(r.ideas) }));
    },

    async cityIdeas(codes: string[]): Promise<Map<string, number>> {
      const rows = await db.query<{ code: string; ideas: number }>(q("setup/city-ideas"), { codes }, read);
      return new Map(rows.map((r) => [r.code, num(r.ideas)]));
    },

    async countries(text: string): Promise<{ iso: string; name: string; cities: number }[]> {
      const rows = await db.query<{ iso: string; name: string; cities: number }>(q("setup/countries"), { q: text.trim().toLowerCase() }, read);
      return rows.map((r) => ({ ...r, cities: num(r.cities) }));
    },

    async get(tripId: string): Promise<StoredSetup | null> {
      const [row] = await db.query<StoredSetup>(q("setup/get"), { tripId }, { readOnly: true });
      return row ?? null;
    },

    /** Marks a run as started; false when another run is already going (and isn't older than `staleMs`). */
    async claim(tripId: string, staleMs = 10 * 60_000): Promise<boolean> {
      const rows = await db.query(q("setup/claim"), { tripId, now: nowIso(), staleBefore: new Date(Date.now() - staleMs).toISOString() });
      return rows.length > 0;
    },

    async save(tripId: string, input: { state: "ready" | "running" | "done" | "failed"; result?: string | null; error?: string | null; answers?: string | null }) {
      await db.query(q("setup/save"), {
        tripId,
        state: input.state,
        result: input.result ?? null,
        error: input.error ?? null,
        answers: input.answers ?? null,
        now: nowIso(),
      });
    },
  };
}
