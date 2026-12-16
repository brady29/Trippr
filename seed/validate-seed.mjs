// Checks seed/*.json for broken references: node seed/validate-seed.mjs
import { readFileSync } from "node:fs";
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
    `${activities.length} activities, ${areas.length} areas, ${trip.routes.length} routes; world: ` +
    `${world.countries.length} countries, ${world.cities.length} cities, ${world.airports.length} airports`,
);
for (const s of summary) console.log(`  ${s}`);
if (errors.length) {
  console.error(`\n${errors.length} problem(s):\n  ${errors.join("\n  ")}`);
  process.exit(1);
}
console.log("Seed data is consistent.");
