/**
 * Travel geography: how far apart two places are and which modes can connect them, from what each place has
 * (airport, high-speed or regular rail station), whether a road connects them and whether their rail networks
 * join up. How long and how much each mode takes is the Leg estimate (leg.ts).
 */

export type TravelMode = "flight" | "hsr" | "train" | "bus" | "car" | "boat";
export type TravelPriority = "balanced" | "fastest" | "cheapest";

export interface PlaceFacts {
  code: string;
  name: string;
  countryIso: string;
  lat: number;
  lon: number;
  airport: boolean;
  /** A high-speed rail station. */
  hsr: boolean;
  /** Any rail station (high-speed stations count). */
  rail: boolean;
}

export interface KnownLink {
  mode: string;
  minutes?: number | null;
  costCad?: number | null;
  source?: string | null;
  note?: string | null;
}

export const TRAVEL_LABEL: Record<TravelMode, string> = {
  flight: "Fly",
  hsr: "High-speed train",
  train: "Train",
  bus: "Bus",
  car: "Rental car",
  boat: "Boat",
};

/** Value of a traveller's hour, used to balance money against time. */
export const HOUR_VALUE_CAD = 20;

const R_EARTH_KM = 6371;
export function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Places you can drive or take a bus between. Islands are listed by city
 * code; everything else falls back to a landmass per country.
 */
const ISLAND_BY_CITY: Record<string, string> = {
  OKA: "okinawa",
  CJU: "jeju",
  SYX: "hainan",
  // Philippines: each island on its own.
  MNL: "luzon", ENI: "palawan", PPS: "palawan", USU: "busuanga", CEB: "cebu", TAG: "bohol", MPH: "panay", IAO: "siargao",
  // Indonesia.
  JKT: "java", JOG: "java", SUB: "java", MLG: "java", BDO: "java",
  DPS: "bali", LOP: "lombok", LBJ: "flores", KOM: "komodo", UPG: "sulawesi", SOQ: "papua", KNO: "sumatra",
  // Borneo (Malaysia and Brunei share it).
  BKI: "borneo", KCH: "borneo", BWN: "borneo",
  // Malaysian islands.
  LGK: "langkawi", PEN: "penang",
  // Thai islands.
  USM: "samui", HKT: "phuket",
  PQC: "phuquoc",
  // North America: islands with no road to the mainland.
  HNL: "oahu", OGG: "maui", KOA: "hawaii", LIH: "kauai", YYJ: "vancouverisland", YCD: "vancouverisland", YYT: "newfoundland",
  // Europe: islands with no road to the mainland.
  PMI: "mallorca", IBZ: "ibiza", MAH: "menorca", LPA: "grancanaria", TFS: "tenerife", TFN: "tenerife", ACE: "lanzarote", FUE: "fuerteventura",
  PMO: "sicily", CTA: "sicily", CAG: "sardinia", OLB: "sardinia", AJA: "corsica", BIA: "corsica", MLA: "malta",
  JTR: "santorini", JMK: "mykonos", HER: "crete", CHQ: "crete", RHO: "rhodes", CFU: "corfu", FNC: "madeira", PDL: "azores",
};
const LANDMASS_BY_COUNTRY: Record<string, string> = {
  JP: "japan", KR: "korea", TW: "taiwan", LK: "srilanka", MV: "maldives", PH: "luzon", ID: "java",
  CN: "asia", HK: "asia", MO: "asia", MN: "asia", VN: "asia", LA: "asia", KH: "asia", TH: "asia", MY: "asia", SG: "asia", NP: "asia",
  BN: "borneo",
  // North America by road (Hawaii and the islands below are their own).
  CA: "northamerica", US: "northamerica", MX: "northamerica",
  // Mainland Europe by road (Britain, Ireland and Iceland are their own, and so are the islands below).
  ...Object.fromEntries(
    ["FR", "ES", "PT", "IT", "DE", "NL", "BE", "LU", "CH", "AT", "LI", "MC", "AD", "SM", "CZ", "SK", "PL", "HU", "SI", "HR", "BA", "RS", "ME", "AL", "MK", "GR", "BG", "RO", "DK", "SE", "NO", "EE", "LV", "LT"].map((iso) => [iso, "europe"]),
  ),
  // Finland's only road to Sweden is round the top of the Gulf of Bothnia, far longer than the straight line, and
  // Helsinki to Tallinn is a ferry: Finland is its own.
  FI: "finland",
  // Islands and island nations with no road off them.
  GB: "britain", IE: "ireland", IS: "iceland", CY: "cyprus", MT: "malta", PR: "puertorico", JM: "jamaica", CU: "cuba", BS: "bahamas", BB: "barbados",
};

/**
 * Islands found by where a place is, for the catalogue's thousands of towns that ISLAND_BY_CITY can't list. Each box
 * is [countries, island, south, north, west, east]; an island of "" puts each place in the box on its own, for island
 * groups where the boxes would be too fiddly (so no road is offered between them). The boxes are drawn to keep out
 * the mainland nearby, and some small islands fall through: those keep their country's road links.
 */
const ISLAND_BOXES: readonly [string, string, number, number, number, number][] = [
  // Greece.
  ["GR", "crete", 34.7, 35.75, 23.4, 26.4],
  ["GR", "", 35.8, 40.4, 25.9, 30], // the East Aegean and the Dodecanese, from Lesbos to Rhodes
  ["GR", "", 36.3, 37.75, 24.25, 25.9], // the Cyclades
  ["GR", "corfu", 39.35, 39.85, 19.6, 20.15],
  ["GR", "", 37.6, 38.55, 20.3, 21.0], // Kefalonia, Ithaca and Zakynthos
  ["GR", "", 40.4, 40.82, 24.5, 25.8], // Thasos and Samothrace
  ["GR", "", 39.05, 39.3, 23.4, 24.0], // Skiathos, Skopelos and Alonissos
  ["GR", "", 38.75, 39.0, 24.35, 24.7], // Skyros
  // Italy and France.
  ["IT", "sicily", 36.5, 38.4, 12.0, 15.62],
  ["IT", "sardinia", 38.8, 41.3, 8.1, 9.9],
  ["FR", "corsica", 41.3, 43.05, 8.5, 9.6],
  // Spain and Portugal: the Balearics, the Canaries island by island, Ceuta and Melilla, Madeira and the Azores.
  ["ES", "mallorca", 39.25, 40.0, 2.3, 3.5],
  ["ES", "menorca", 39.78, 40.1, 3.75, 4.35],
  ["ES", "ibiza", 38.6, 39.15, 1.1, 1.65],
  ["ES", "lanzarote", 28.8, 29.3, -13.9, -13.35],
  ["ES", "fuerteventura", 28.0, 28.78, -14.55, -13.8],
  ["ES", "grancanaria", 27.7, 28.2, -15.85, -15.35],
  ["ES", "tenerife", 27.95, 28.6, -16.95, -16.1],
  ["ES", "", 27.6, 29.5, -18.2, -12], // the other Canaries
  ["ES", "", 35.1, 35.95, -5.5, -2.8], // Ceuta and Melilla, in Africa
  ["PT", "madeira", 32.6, 32.9, -17.3, -16.6],
  ["PT", "", 30, 40, -32, -15], // the Azores and Porto Santo
  // Northern Europe: Bornholm, Gotland, the Åland Islands and Estonia's islands.
  ["DK", "bornholm", 54.95, 55.35, 14.6, 15.25],
  ["SE", "gotland", 56.85, 58.0, 18.0, 19.4],
  ["FI", "aland", 59.85, 60.6, 19.2, 21.1],
  ["EE", "", 57.9, 59.1, 21.7, 23.4], // Saaremaa and Hiiumaa
  // Croatia's Dalmatian islands and Cres–Lošinj.
  ["HR", "brac", 43.24, 43.42, 16.38, 16.95],
  ["HR", "hvar", 43.08, 43.23, 16.4, 17.0],
  ["HR", "hvar", 43.08, 43.15, 17.0, 17.2], // its long east end, south of the Makarska coast
  ["HR", "korcula", 42.9, 42.99, 16.6, 17.15],
  ["HR", "vis", 42.95, 43.1, 15.9, 16.35],
  ["HR", "lastovo", 42.7, 42.8, 16.75, 16.98],
  ["HR", "mljet", 42.7, 42.8, 17.3, 17.75],
  ["HR", "creslosinj", 44.5, 45.0, 14.25, 14.55],
  // The British Isles: Northern Ireland is on Ireland, and the Hebrides, Orkney, Shetland and the Isle of Wight are off Britain.
  ["GB", "ireland", 54.0, 55.35, -8.2, -5.4],
  ["GB", "", 57.75, 58.7, -7.8, -6.1], // Lewis and Harris
  ["GB", "", 56.8, 57.75, -7.8, -7.0], // the Uists and Barra
  ["GB", "", 58.65, 61, -3.6, 0], // Orkney and Shetland
  ["GB", "isleofwight", 50.55, 50.72, -1.59, -1.4],
  ["GB", "isleofwight", 50.55, 50.77, -1.4, -1.06],
  // North America: Hawaii island by island, Alaska's panhandle, islands off New England, California, Washington and
  // the Yucatán, Vancouver Island and Newfoundland.
  ["US", "oahu", 21.2, 21.75, -158.3, -157.6],
  ["US", "maui", 20.55, 21.05, -156.7, -155.95],
  ["US", "hawaii", 18.9, 20.3, -156.1, -154.8],
  ["US", "kauai", 21.85, 22.25, -159.8, -159.25],
  ["US", "", 18.5, 22.5, -161, -154.5], // Hawaii's other islands
  ["US", "", 54.5, 59.5, -137.5, -130], // Juneau, Sitka and Ketchikan have no road out
  ["US", "", 41.2, 41.48, -70.85, -69.9], // Martha's Vineyard and Nantucket
  ["US", "catalina", 33.28, 33.5, -118.62, -118.28],
  ["US", "", 48.4, 48.8, -123.25, -122.75], // the San Juan Islands
  ["MX", "cozumel", 20.25, 20.6, -87.05, -86.7],
  ["MX", "islamujeres", 21.19, 21.27, -86.76, -86.69],
  ["CA", "vancouverisland", 48.3, 50.8, -128.5, -123.3],
  ["CA", "newfoundland", 46.6, 51.7, -59.5, -52.6],
];

/** Where each road landmass actually is: a place of that country outside it (an overseas territory) is its own. */
const LANDMASS_BOUNDS: Record<string, [number, number, number, number]> = {
  europe: [34, 72, -11, 45],
  finland: [59.5, 70.5, 19, 32],
  northamerica: [14, 72, -170, -52],
};

/**
 * The land a place is on: two places on the same land can be reached by road. Countries not listed are islands of
 * their own (each city by itself), which never offers a road that isn't there.
 */
export function landmassOf(p: Pick<PlaceFacts, "code" | "countryIso"> & { lat?: number; lon?: number }): string {
  const own = `${p.countryIso}-${p.code}`;
  const byCity = ISLAND_BY_CITY[p.code];
  if (byCity) return byCity;
  const land = LANDMASS_BY_COUNTRY[p.countryIso];
  if (!land) return own;
  if (p.lat == null || p.lon == null) return land;
  const { lat, lon } = p;
  for (const [countries, island, south, north, west, east] of ISLAND_BOXES) {
    if (countries === p.countryIso && lat >= south && lat <= north && lon >= west && lon <= east) return island || own;
  }
  const bounds = LANDMASS_BOUNDS[land];
  if (bounds && !(lat >= bounds[0] && lat <= bounds[1] && lon >= bounds[2] && lon <= bounds[3])) return own;
  return land;
}

/** Rail networks that actually connect across borders (China–Laos railway, Thailand–Malaysia–Singapore). */
const RAIL_NETWORK: Record<string, string> = {
  JP: "jp", KR: "kr", TW: "tw", CN: "cn", HK: "cn", LA: "cn", VN: "vn", TH: "sea", MY: "sea", SG: "sea", KH: "sea", ID: "id",
};
export function railConnected(a: PlaceFacts, b: PlaceFacts): boolean {
  const na = RAIL_NETWORK[a.countryIso];
  if (!na || na !== RAIL_NETWORK[b.countryIso]) return false;
  // Indonesian rail only runs on Java (and Sumatra separately).
  if (na === "id") return landmassOf(a) === landmassOf(b);
  // Penang Island and Langkawi have no trains of their own.
  return landmassOf(a) === landmassOf(b) || (landmassOf(a) === "asia" && landmassOf(b) === "asia");
}

/** Which modes are physically possible between two places. */
export function possibleModes(a: PlaceFacts, b: PlaceFacts, km: number): TravelMode[] {
  const modes: TravelMode[] = [];
  const sameLand = landmassOf(a) === landmassOf(b);
  if (a.airport && b.airport && km >= 150) modes.push("flight");
  if (a.hsr && b.hsr && railConnected(a, b) && km <= 2600) modes.push("hsr");
  if (a.rail && b.rail && railConnected(a, b) && km <= 2000 && !(a.hsr && b.hsr && km < 300)) modes.push("train");
  if (sameLand && km * 1.3 <= 1300) modes.push("bus");
  if (sameLand && km * 1.3 <= 900) modes.push("car");
  return modes;
}

export function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? `${h} h${m ? ` ${m} min` : ""}` : `${m} min`;
}
