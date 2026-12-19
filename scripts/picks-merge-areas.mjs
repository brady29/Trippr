// Copies the neighbourhoods written with the picks (seed/picks/<CITY>.json, `areas`) into seed/areas.json, which
// the explorer migration and the trip-setup planners read. Areas already there (same id) are left as they are.
// node scripts/picks-merge-areas.mjs   (pnpm picks:merge-areas)
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const seed = resolve(import.meta.dirname, "../seed");
const file = join(seed, "areas.json");
const doc = JSON.parse(readFileSync(file, "utf8"));
const have = new Set(doc.areas.map((a) => a.id));
// Only cities in seed/cities.json: the explorer migration's trip and areas.json's checks know no others. The planners
// read a world-list city's areas from its picks file.
const known = new Set(JSON.parse(readFileSync(join(seed, "cities.json"), "utf8")).map((c) => c.code));
let added = 0;
for (const name of readdirSync(join(seed, "picks")).filter((f) => f.endsWith(".json")).sort()) {
  const picks = JSON.parse(readFileSync(join(seed, "picks", name), "utf8"));
  if (!known.has(picks.city)) continue;
  for (const a of picks.areas ?? []) {
    if (have.has(a.id)) continue;
    doc.areas.push({ id: a.id, city: picks.city, name: a.name, vibes: a.vibes, lat: a.lat, lon: a.lon, ...(a.radiusKm ? { radiusKm: a.radiusKm } : {}) });
    have.add(a.id);
    added++;
  }
}
// The file's own layout: the header fields, then one area per line.
const line = (a) => "    " + JSON.stringify(a).replace(/":/g, '": ').replace(/,"/g, ', "').replace(/^\{/, "{ ").replace(/\}$/, " }").replace(/","/g, '", "');
const head = Object.entries(doc).filter(([k]) => k !== "areas").map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},`);
writeFileSync(file, ["{", ...head, '  "areas": [', doc.areas.map(line).join(",\n"), "  ]", "}", ""].join("\n"));
console.log(`${added} areas added; seed/areas.json now has ${doc.areas.length}.`);
