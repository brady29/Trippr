/**
 * Builds src/dev/graph-fixture.json: a GraphJSON for the seeded sample
 * trip (made up, like everything in seed/), used only for local development (?fixture=1 or
 * NEXT_PUBLIC_GRAPH_FIXTURE=1 with `next dev`) before the backend's
 * /trips/:id/graph endpoint exists. Never used in production.
 *
 * Hubs and legs for the Main route use approximate coordinates (marked
 * "verify"). Areas are a few well-known districts; the two hotels are
 * obvious examples.
 *
 *   node apps/web/scripts/build-graph-fixture.mjs
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const seedDir = resolve(here, "../../../seed");
const read = (f) => JSON.parse(readFileSync(resolve(seedDir, f), "utf8"));

const countries = read("countries.json");
const cities = read("cities.json");
const activities = read("activities.json");
const trip = read("trip.json");
const routes = trip.routes.map(read);

const TAGS = ["sport", "tech", "nature", "culture", "food"];
const primary = (tags) => TAGS.find((t) => tags?.includes(t)) ?? "other";
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

const nodes = new Map();
const edges = [];
const add = (n) => {
  if (!nodes.has(n.id)) nodes.set(n.id, n);
  return nodes.get(n.id);
};
const link = (type, source, target, attrs) => edges.push({ id: `${type}:${source}->${target}`, type, source, target, ...(attrs ? { attrs } : {}) });

const countryOf = new Map(cities.map((c) => [c.code, c.country]));
const colorOf = new Map(countries.map((k) => [k.iso, k.color]));
const cityByCode = new Map(cities.map((c) => [c.code, c]));

const tripId = `trip:${trip.id}`;
add({ id: tripId, type: "trip", label: trip.name, attrs: { startDate: trip.startDate, homeCity: trip.homeCity }, style: {} });

const usedCities = new Set();
const addCity = (code) => {
  const c = cityByCode.get(code);
  usedCities.add(code);
  const iso = countryOf.get(code);
  const k = countries.find((x) => x.iso === iso);
  add({ id: `country:${iso}`, type: "country", label: k.name, attrs: { iso }, style: { color: k.color } });
  const node = add({
    id: `city:${code}`,
    type: "city",
    label: c.name,
    lat: c.lat,
    lon: c.lon,
    cityCode: code,
    attrs: { code, countryIso: iso },
    style: { color: colorOf.get(iso), routes: [] },
  });
  if (!edges.some((e) => e.id === `IN:city:${code}->country:${iso}`)) link("IN", `city:${code}`, `country:${iso}`);
  return node;
};

// Approximate hubs for the sample trip's Main route, plus Shanghai.
const HUBS = {
  airports: {
    ICN: ["Seoul Incheon", 37.46, 126.44, "SEL"],
    PUS: ["Busan Gimhae", 35.18, 128.94, "PUS"],
    TPE: ["Taipei Taoyuan", 25.08, 121.23, "TPE"],
    HKG: ["Hong Kong International", 22.31, 113.91, "HKG"],
    PEK: ["Beijing Capital", 40.08, 116.58, "BJS"],
    BKK: ["Bangkok Suvarnabhumi", 13.69, 100.75, "BKK"],
    PVG: ["Shanghai Pudong", 31.14, 121.81, "SHA"],
  },
  stations: {
    "stn-seoul": ["Seoul Station", 37.555, 126.97, "SEL"],
    "stn-busan": ["Busan Station", 35.115, 129.04, "PUS"],
    "stn-west-kowloon": ["Hong Kong West Kowloon", 22.3, 114.17, "HKG"],
    "stn-futian": ["Futian", 22.54, 114.06, "SZX"],
    "stn-guangzhou-south": ["Guangzhou South", 22.99, 113.27, "CAN"],
    "stn-changsha-south": ["Changsha South", 28.15, 113.06, "CSX"],
    "stn-wuhan": ["Wuhan", 30.61, 114.42, "WUH"],
    "stn-beijing-west": ["Beijing West", 39.89, 116.32, "BJS"],
    "stn-krung-thep-aphiwat": ["Krung Thep Aphiwat", 13.8, 100.54, "BKK"],
    "stn-chiang-mai": ["Chiang Mai", 18.785, 99.017, "CNX"],
    "stn-shanghai-hongqiao": ["Shanghai Hongqiao", 31.19, 121.32, "SHA"],
  },
};
const hubNode = (kind, id) => {
  const [name, lat, lon, city] = kind === "airport" ? HUBS.airports[id] : HUBS.stations[id];
  const nodeId = kind === "airport" ? `apt:${id}` : `stn:${id}`;
  if (!nodes.has(nodeId)) {
    addCity(city);
    add({ id: nodeId, type: kind, label: name, lat, lon, cityCode: city, attrs: { code: kind === "airport" ? id : null, verify: true }, style: { routes: [] } });
    link("SERVES", nodeId, `city:${city}`);
  }
  return nodes.get(nodeId);
};
// Default hub per city and mode (spec: "a default hub per city and mode").
const DEFAULT_HUB = {
  SEL: { flight: ["airport", "ICN"], rail: ["station", "stn-seoul"] },
  PUS: { flight: ["airport", "PUS"], rail: ["station", "stn-busan"] },
  TPE: { flight: ["airport", "TPE"] },
  HKG: { rail: ["station", "stn-west-kowloon"], flight: ["airport", "HKG"] },
  SZX: { rail: ["station", "stn-futian"] },
  CAN: { rail: ["station", "stn-guangzhou-south"] },
  CSX: { rail: ["station", "stn-changsha-south"] },
  WUH: { rail: ["station", "stn-wuhan"] },
  BJS: { flight: ["airport", "PEK"], rail: ["station", "stn-beijing-west"] },
  BKK: { flight: ["airport", "BKK"], rail: ["station", "stn-krung-thep-aphiwat"] },
  CNX: { rail: ["station", "stn-chiang-mai"] },
};
const railish = (m) => m === "hsr" || m === "train" || m === "maglev";

const plannedBy = new Map(); // activity id -> route ids
for (const route of routes) {
  const rId = `route:${route.id}`;
  add({ id: rId, type: "route", label: route.name, attrs: { tags: route.tags, isCurrent: route.isCurrent }, style: { routes: [route.id] } });
  link("HAS_ROUTE", tripId, rId);
  const short = route.id.replace(/^route-/, "");
  let cursor = trip.startDate;
  let prev = null;
  route.stops.forEach((s, i) => {
    const city = addCity(s.city);
    city.style.routes = [...new Set([...(city.style.routes ?? []), route.id])];
    const sId = `stop:stop-${short}-${String(i + 1).padStart(2, "0")}`;
    const arrive = cursor;
    const depart = addDays(arrive, s.nights);
    cursor = depart;
    add({
      id: sId,
      type: "stop",
      label: `${i + 1}. ${city.label}`,
      lat: city.lat,
      lon: city.lon,
      cityCode: s.city,
      attrs: { order: i, nights: s.nights, routeId: route.id, routeName: route.name, arriveMode: s.arriveMode ?? "flight" },
      style: { routes: [route.id] },
    });
    link("HAS_STOP", rId, sId, { order: i });
    link("AT", sId, `city:${s.city}`);
    if (prev) link("NEXT", prev.id, sId);
    for (const a of s.plans ?? []) {
      plannedBy.set(a, [...(plannedBy.get(a) ?? []), { route: route.id, stop: sId }]);
    }
    // Legs: Main route only, between consecutive stops.
    if (route.id === "route-main" && prev) {
      const mode = s.arriveMode ?? "flight";
      const want = railish(mode) ? "rail" : "flight";
      const fromDef = DEFAULT_HUB[prev.cityCode]?.[want] ?? DEFAULT_HUB[prev.cityCode]?.flight ?? DEFAULT_HUB[prev.cityCode]?.rail;
      const toDef = DEFAULT_HUB[s.city]?.[want] ?? DEFAULT_HUB[s.city]?.flight ?? DEFAULT_HUB[s.city]?.rail;
      if (fromDef && toDef) {
        const from = hubNode(...fromDef);
        const to = hubNode(...toDef);
        from.style.routes = [...new Set([...(from.style.routes ?? []), route.id])];
        to.style.routes = [...new Set([...(to.style.routes ?? []), route.id])];
        const lId = `leg:lg-${short}-${String(i + 1).padStart(2, "0")}`;
        const status = i === 1 ? "booked" : i === 2 ? "held" : "idea";
        add({
          id: lId,
          type: "leg",
          label: `${from.attrs.code ?? from.label.split(" ")[0]} → ${to.attrs.code ?? to.label.split(" ")[0]}`,
          attrs: { mode, seq: 0, status, stopId: sId, routeId: route.id, departAt: null, arriveAt: null, operator: null, number: null, priceCad: null, from: from.id, to: to.id },
          style: { mode, status, routes: [route.id] },
        });
        link("ARRIVES_VIA", sId, lId, { seq: 0 });
        link("FROM", lId, from.id);
        link("TO", lId, to.id);
      }
    }
    prev = nodes.get(sId);
  });
}

for (const a of activities) {
  if (!usedCities.has(a.city)) continue;
  const plans = plannedBy.get(a.id) ?? [];
  const id = `act:${a.id}`;
  add({
    id,
    type: "activity",
    label: a.title,
    cityCode: a.city,
    attrs: { when: a.when ?? null, costCad: a.costCad ?? null, tags: a.tags ?? [] },
    style: {
      tag: primary(a.tags),
      tags: a.tags ?? [],
      planned: plans.length > 0,
      fixedDate: Boolean(a.when),
      votes: a.id === "act-dim-sum" ? 3 : a.id === "act-sel-bukhansan" ? 2 : 0,
      routes: [...new Set(plans.map((p) => p.route))],
    },
  });
  link("IN", id, `city:${a.city}`);
  for (const p of plans) link("PLANS", p.stop, id);
}

// A few well-known districts (approximate centres), and two example hotels.
const AREAS = [
  ["SEL", "Myeongdong", 37.564, 126.985, ["central", "food"]],
  ["SEL", "Bukchon", 37.582, 126.983, ["culture", "quiet"]],
  ["PUS", "Haeundae", 35.16, 129.16, ["beach"]],
  ["TPE", "Ximending", 25.042, 121.507, ["nightlife", "food"]],
  ["HKG", "Sheung Wan", 22.286, 114.15, ["food", "culture"]],
  ["CAN", "Tianhe", 23.13, 113.32, ["central", "transit"]],
  ["BJS", "Dongcheng hutongs (Gulou)", 39.94, 116.394, ["culture"]],
  ["BKK", "Rattanakosin (Old Town)", 13.752, 100.494, ["culture"]],
  ["CNX", "Old City", 18.788, 98.986, ["culture", "food"]],
];
for (const [city, name, lat, lon, vibes] of AREAS) {
  const id = `area:${city.toLowerCase()}-${name.toLowerCase().replace(/[^a-z]+/g, "-").replace(/-$/, "")}`;
  add({ id, type: "area", label: name, lat, lon, cityCode: city, attrs: { vibes }, style: { votes: 0 } });
  link("IN", id, `city:${city}`);
}
const HOTELS = [
  ["hotel:example-myeongdong", "Example hotel (Myeongdong)", "area:sel-myeongdong", "SEL", 37.5635, 126.986, 160, "stop:stop-main-01", "chosen"],
  ["hotel:example-sheung-wan", "Example hotel (Sheung Wan)", "area:hkg-sheung-wan", "HKG", 22.2865, 114.151, 150, "stop:stop-main-04", "shortlist"],
];
for (const [id, label, area, city, lat, lon, price, stop, status] of HOTELS) {
  add({ id, type: "hotel", label, lat, lon, cityCode: city, attrs: { priceCadPerNight: price, priceBasis: "room", sleeps: 2, example: true }, style: { status, routes: ["route-main"] } });
  link("IN", id, area);
  link("STAYS_AT", stop, id, { status });
}

const list = [...nodes.values()];
const counts = {};
for (const n of list) counts[n.type] = (counts[n.type] ?? 0) + 1;

const graph = {
  nodes: list,
  edges,
  meta: {
    tripId: trip.id,
    scope: "trip",
    routeId: null,
    city: null,
    truncated: false,
    counts,
    generatedAt: new Date().toISOString(),
    routes: routes.map((r) => ({ id: r.id, name: r.name, isCurrent: Boolean(r.isCurrent) })),
    tripStart: trip.startDate,
  },
};

const out = resolve(here, "../src/dev/graph-fixture.json");
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(graph, null, 1)}\n`);
console.log(`wrote ${out}: ${list.length} nodes, ${edges.length} edges`, counts);
