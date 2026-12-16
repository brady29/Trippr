/**
 * pnpm map:gaps [--trip asia-2027] [--fix] [--json] [--seed]
 *
 * Lists every stop and planned activity on a trip that has no exact place on the map, and why: a city without
 * coordinates, an activity never looked up, a lookup rejected for being too far from the city, or not found
 * (docs/mindtrip-features-spec.md, feature 9). Read-only unless asked:
 *   --fix   gives cities without coordinates theirs from the GeoNames world list, by name and country;
 *   --seed  applies the schema and loads seed/ first (for a throwaway graph: set FALKORDB_GRAPH to a new name).
 */
import { applySchema, createGraphClient, dbConfigFromEnv } from "@gadaboo/api/db";
import { fillCityCoords } from "@gadaboo/api/city-coords";
import { formatGaps, mapGaps } from "@gadaboo/api/map-gaps";
import { migrateGraphExplorer, seedDatabase } from "@gadaboo/api/seed";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const tripId = option("--trip") ?? "asia-2027";
const seedDir = resolve(import.meta.dirname, "../seed");

const db = await createGraphClient(dbConfigFromEnv());
try {
  if (flag("--seed")) {
    await applySchema(db, readFileSync(resolve(import.meta.dirname, `../db/schema/${db.dialect}.cypher`), "utf8"));
    await seedDatabase(db, { seedDir, world: !flag("--no-world") });
    await migrateGraphExplorer(db, { seedDir });
  }
  if (flag("--fix")) {
    const result = await fillCityCoords(db, { seedDir });
    for (const c of result.fixed) console.log(`Gave ${c.name} (${c.code}) coordinates ${c.lat}, ${c.lon} from GeoNames.`);
    for (const c of result.missing) console.log(`No GeoNames city named ${c.name} in ${c.countryIso ?? "an unknown country"} (${c.code}).`);
  }
  const report = await mapGaps(db, tripId);
  console.log(flag("--json") ? JSON.stringify(report, null, 2) : formatGaps(report));
} finally {
  await db.close();
}
