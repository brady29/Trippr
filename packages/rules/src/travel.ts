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
  // North America by road (Hawaii and the islands above are listed by city).
  CA: "northamerica", US: "northamerica", MX: "northamerica",
  // Mainland Europe by road (Britain, Ireland and Iceland are their own).
  ...Object.fromEntries(
    ["FR", "ES", "PT", "IT", "DE", "NL", "BE", "LU", "CH", "AT", "LI", "MC", "AD", "SM", "CZ", "SK", "PL", "HU", "SI", "HR", "BA", "RS", "ME", "AL", "MK", "GR", "BG", "RO", "DK", "SE", "NO", "FI"].map((iso) => [iso, "europe"]),
  ),
  // Islands and island nations with no road off them.
  GB: "britain", IE: "ireland", IS: "iceland", CY: "cyprus", PR: "puertorico", JM: "jamaica", CU: "cuba", BS: "bahamas", BB: "barbados",
};
/**
 * The land a place is on: two places on the same land can be reached by road. Countries not listed are islands of
 * their own (each city by itself), which never offers a road that isn't there.
 */
export function landmassOf(p: Pick<PlaceFacts, "code" | "countryIso">): string {
  return ISLAND_BY_CITY[p.code] ?? LANDMASS_BY_COUNTRY[p.countryIso] ?? `${p.countryIso}-${p.code}`;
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
