// Checks seed/*.json for broken references: node seed/validate-seed.mjs
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const read = (f) => JSON.parse(readFileSync(join(dir, f), "utf8"));
const errors = [];
const fail = (msg) => errors.push(msg);
const unique = (items, key, label) => {
  const seen = new Set();
  for (const i of items) {
    if (seen.has(i[key])) fail(`duplicate ${label} ${i[key]}`);
    seen.add(i[key]);
  }
  return seen;
};

const countries = read("countries.json");
const cities = read("cities.json");
const activities = read("activities.json");
const { links } = read("links.json");
const hubs = read("hubs.json");
const areas = read("areas.json").areas;
const trip = read("trip.json");

const isos = unique(countries, "iso", "country");
const codes = unique(cities, "code", "city");
codes.add("YTO"); // home city: Toronto is in seed/world/, which the hubs may refer to
const actIds = unique(activities, "id", "activity");
const hubIds = unique(hubs.hubs, "hubId", "hub");
unique(areas, "id", "area");

for (const c of cities) {
  if (!isos.has(c.country)) fail(`city ${c.code}: unknown country ${c.country}`);
  if (!/^[A-Z]{3}$/.test(c.code)) fail(`city ${c.code}: code must be three capital letters`);
  if (Math.abs(c.lat) > 90 || Math.abs(c.lon) > 180) fail(`city ${c.code}: bad coordinates`);
}
const actCity = new Map(activities.map((a) => [a.id, a.city]));
for (const a of activities) {
  if (!codes.has(a.city)) fail(`activity ${a.id}: unknown city ${a.city}`);
  if (a.mapsQuery !== undefined && (typeof a.mapsQuery !== "string" || a.mapsQuery.length < 4)) fail(`activity ${a.id}: bad mapsQuery`);
}
for (const l of links) {
  if (!codes.has(l.from)) fail(`link: unknown city ${l.from}`);
  if (!codes.has(l.to)) fail(`link: unknown city ${l.to}`);
}
for (const h of hubs.hubs) {
  if (!codes.has(h.cityCode)) fail(`hub ${h.hubId}: unknown city ${h.cityCode}`);
  for (const s of h.serves ?? []) if (!codes.has(s)) fail(`hub ${h.hubId}: serves unknown city ${s}`);
}
if (!hubIds.has(hubs.home)) fail(`home hub ${hubs.home} missing`);
for (const [city, modes] of Object.entries(hubs.defaults)) {
  if (!codes.has(city)) fail(`defaults: unknown city ${city}`);
  for (const [mode, hub] of Object.entries(modes)) if (!hubIds.has(hub)) fail(`defaults ${city}.${mode}: unknown hub ${hub}`);
}
for (const l of hubs.links ?? []) {
  if (!hubIds.has(l.from) || !hubIds.has(l.to)) fail(`hub link ${l.from}-${l.to}: unknown hub`);
}
for (const a of areas) if (!codes.has(a.city)) fail(`area ${a.id}: unknown city ${a.city}`);
for (const a of areas) {
  if (a.radiusKm !== undefined && !(typeof a.radiusKm === "number" && a.radiusKm >= 0.2 && a.radiusKm <= 10)) fail(`area ${a.id}: radiusKm must be a number from 0.2 to 10 (default 1.5)`);
}

// The world (seed/world/): every code unique across both lists, every city in a known country, every airport
// serving a city that exists.
const world = { countries: read("world/countries.json").countries, cities: read("world/cities.json").cities, airports: read("world/airports.json").airports };
for (const k of world.countries) if (isos.has(k.iso)) fail(`world country ${k.iso} is also in countries.json`);
const allIsos = new Set([...isos, ...world.countries.map((k) => k.iso)]);
const allCodes = new Set(cities.map((c) => c.code));
for (const c of world.cities) {
  if (allCodes.has(c.code)) fail(`world city ${c.code} (${c.name}): code already used`);
  allCodes.add(c.code);
  if (!/^[A-Z]{3}$/.test(c.code)) fail(`world city ${c.code}: code must be three capital letters`);
  if (!allIsos.has(c.country)) fail(`world city ${c.code}: unknown country ${c.country}`);
}
for (const a of world.airports) if (!allCodes.has(a.cityCode)) fail(`world airport ${a.code}: unknown city ${a.cityCode}`);

// Picks (seed/picks/<CITY>.json, docs/picks.md): a curated starting list per city.
const taxonomy = new Map(
  readFileSync(join(dir, "../pipelines/config/taxonomy.csv"), "utf8")
    .trim()
    .split("\n")
    .slice(1)
    .map((l) => l.split(",")),
);
const radiusKm = new Map(
  readFileSync(join(dir, "../pipelines/config/city_radius.csv"), "utf8")
    .trim()
    .split("\n")
    .slice(1)
    .map((l) => l.split(","))
    .map(([code, km]) => [code, Number(km)]),
);
// Picks may be for a city in seed/cities.json or in the world list (seed/world/cities.json).
const cityByCode = new Map([...cities, ...read("world/cities.json").cities].map((c) => [c.code, c]));
const kmBetween = (a, b) => {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
};
const BEST = new Set(["morning", "afternoon", "evening", "night", "any"]);
const PRICE = new Set(["free", "$", "$$", "$$$"]);
const GOOD = new Set(["rain", "families", "nightlife", "views"]);
const VIBES = new Set(["central", "transit", "food", "nightlife", "culture", "quiet", "beach", "budget"]);
const BANNED = /\b(must-see|must see|hidden gem|iconic)\b/i;
const pickIds = new Set();
// A picks area copied into areas.json by picks:merge-areas has the same id there, for the same city and name.
const seedAreas = new Map(areas.map((a) => [a.id, a]));
const areaIds = new Set();
let pickCount = 0;
let pickCities = 0;
const picksDir = join(dir, "picks");
for (const file of existsSync(picksDir) ? readdirSync(picksDir).filter((f) => f.endsWith(".json")).sort() : []) {
  const where = `picks/${file}`;
  let doc;
  try {
    doc = read(where);
  } catch (e) {
    fail(`${where}: not JSON (${e.message})`);
    continue;
  }
  const city = cityByCode.get(doc.city);
  if (!city) {
    fail(`${where}: unknown city ${doc.city}`);
    continue;
  }
  if (file !== `${doc.city}.json`) fail(`${where}: file name must be ${doc.city}.json`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(doc.writtenOn ?? "")) fail(`${where}: writtenOn must be a date`);
  if (!Array.isArray(doc.picks) || doc.picks.length === 0) fail(`${where}: no picks`);
  const limit = radiusKm.get(doc.city) ?? 25;
  const titles = new Set();
  for (const p of doc.picks ?? []) {
    const at = `${where} ${p.id}`;
    if (!new RegExp(`^pick-${doc.city.toLowerCase()}-[a-z0-9]+(-[a-z0-9]+)*$`).test(p.id ?? "")) fail(`${at}: id must be pick-${doc.city.toLowerCase()}-<slug>`);
    if (pickIds.has(p.id)) fail(`${at}: duplicate id`);
    pickIds.add(p.id);
    if (typeof p.title !== "string" || p.title.length < 2 || p.title.length > 90) fail(`${at}: title must be 2 to 90 characters`);
    const key = String(p.title).toLowerCase();
    if (titles.has(key)) fail(`${at}: title used twice in ${doc.city}`);
    titles.add(key);
    if (p.nameLocal !== undefined && (typeof p.nameLocal !== "string" || !p.nameLocal || p.nameLocal.length > 120)) fail(`${at}: bad nameLocal`);
    if (!taxonomy.has(p.category)) fail(`${at}: unknown category ${p.category}`);
    if (typeof p.summary !== "string" || p.summary.length < 40 || p.summary.length > 170) fail(`${at}: summary must be 40 to 170 characters (${String(p.summary).length})`);
    else if (BANNED.test(p.summary)) fail(`${at}: summary uses a banned phrase`);
    if (!Number.isInteger(p.durationMin) || p.durationMin < 15 || p.durationMin > 720) fail(`${at}: durationMin must be a whole number from 15 to 720`);
    if (!BEST.has(p.bestTime)) fail(`${at}: bad bestTime ${p.bestTime}`);
    if (typeof p.indoor !== "boolean") fail(`${at}: indoor must be true or false`);
    if (!PRICE.has(p.priceLevel)) fail(`${at}: bad priceLevel ${p.priceLevel}`);
    if (!Array.isArray(p.goodFor) || p.goodFor.some((g) => !GOOD.has(g))) fail(`${at}: goodFor must be a list of rain, families, nightlife, views`);
    if (p.costCad !== undefined && !(typeof p.costCad === "number" && p.costCad >= 0 && p.costCad <= 1000)) fail(`${at}: costCad must be 0 to 1000`);
    if (typeof p.mapsQuery !== "string" || p.mapsQuery.length < 4 || p.mapsQuery.length > 160) fail(`${at}: bad mapsQuery`);
    if (p.dayTrip !== undefined && typeof p.dayTrip !== "boolean") fail(`${at}: dayTrip must be true or false`);
    if (typeof p.lat !== "number" || typeof p.lon !== "number" || Math.abs(p.lat) > 90 || Math.abs(p.lon) > 180) fail(`${at}: lat and lon are required`);
    else {
      const km = kmBetween(city, p);
      if (p.dayTrip ? km > 200 : km > limit) fail(`${at}: ${km.toFixed(0)} km from ${city.name} (limit ${p.dayTrip ? 200 : limit} km${p.dayTrip ? "" : "; a day trip says dayTrip: true"})`);
    }
    if (p.verified !== undefined && p.verified !== null && (p.verified.source !== "overture" || typeof p.verified.id !== "string")) fail(`${at}: bad verified`);
    pickCount++;
  }
  for (const a of doc.areas ?? []) {
    const at = `${where} ${a.id}`;
    if (!new RegExp(`^area-${doc.city.toLowerCase()}-[a-z0-9]+(-[a-z0-9]+)*$`).test(a.id ?? "")) fail(`${at}: area id must be area-${doc.city.toLowerCase()}-<slug>`);
    if (areaIds.has(a.id)) fail(`${at}: duplicate area id`);
    const copied = seedAreas.get(a.id);
    if (copied && (copied.city !== doc.city || copied.name !== a.name)) fail(`${at}: id used by another area in areas.json`);
    areaIds.add(a.id);
    if (typeof a.name !== "string" || a.name.length < 2 || a.name.length > 60) fail(`${at}: bad name`);
    if (!Array.isArray(a.vibes) || !a.vibes.length || a.vibes.some((v) => !VIBES.has(v))) fail(`${at}: vibes must be from ${[...VIBES].join(", ")}`);
    if (typeof a.lat !== "number" || typeof a.lon !== "number") fail(`${at}: lat and lon are required`);
    else if (kmBetween(city, a) > Math.max(limit, 25)) fail(`${at}: too far from ${city.name}`);
  }
  pickCities++;
}

const routeIds = new Set();
const summary = [];
for (const file of trip.routes) {
  const r = read(file);
  if (routeIds.has(r.id)) fail(`duplicate route ${r.id}`);
  routeIds.add(r.id);
  let nights = 0;
  r.stops.forEach((s, i) => {
    nights += s.nights;
    if (!codes.has(s.city)) fail(`${r.id} stop ${i + 1}: unknown city ${s.city}`);
    for (const p of s.plans ?? []) {
      if (!actIds.has(p)) fail(`${r.id} stop ${i + 1}: unknown activity ${p}`);
      else if (actCity.get(p) !== s.city) fail(`${r.id} stop ${i + 1}: ${p} is in ${actCity.get(p)}, not ${s.city}`);
    }
  });
  summary.push(`${r.id}: ${r.stops.length} stops, ${nights} nights`);
}

// The made-up demo trip: its own ids, so it never shares a route, stop or activity with the real trip.
const demo = read("demo-trip.json");
if (demo.id === trip.id) fail(`demo trip can't reuse the trip id ${trip.id}`);
const demoActs = new Map();
for (const a of demo.activities) {
  if (actIds.has(a.id) || demoActs.has(a.id)) fail(`demo activity ${a.id}: id already used`);
  if (!codes.has(a.city)) fail(`demo activity ${a.id}: unknown city ${a.city}`);
  demoActs.set(a.id, a.city);
}
for (const m of demo.members) if (!["owner", "editor", "viewer"].includes(m.role)) fail(`demo member ${m.id}: bad role ${m.role}`);
if (demo.members.filter((m) => m.role === "owner").length !== 1) fail("demo trip needs exactly one owner");
for (const r of demo.routes) {
  if (routeIds.has(r.id)) fail(`demo route ${r.id}: id already used`);
  routeIds.add(r.id);
  r.stops.forEach((s, i) => {
    if (!codes.has(s.city)) fail(`${r.id} stop ${i + 1}: unknown city ${s.city}`);
    for (const p of s.plans ?? []) {
      if (!demoActs.has(p)) fail(`${r.id} stop ${i + 1}: ${p} isn't one of the demo trip's activities`);
      else if (demoActs.get(p) !== s.city) fail(`${r.id} stop ${i + 1}: ${p} is in ${demoActs.get(p)}, not ${s.city}`);
    }
  });
  summary.push(`${r.id} (demo): ${r.stops.length} stops, ${r.stops.reduce((n, s) => n + s.nights, 0)} nights`);
}

console.log(
  `${countries.length} countries, ${cities.length} cities, ${hubs.hubs.length} hubs, ${links.length} links, ` +
    `${activities.length} activities, ${areas.length} areas, ${trip.routes.length} routes, ${pickCount} picks in ${pickCities} cities; world: ` +
    `${world.countries.length} countries, ${world.cities.length} cities, ${world.airports.length} airports`,
);
for (const s of summary) console.log(`  ${s}`);
if (errors.length) {
  console.error(`\n${errors.length} problem(s):\n  ${errors.join("\n  ")}`);
  process.exit(1);
}
console.log("Seed data is consistent.");
