/**
 * Search links into the sites people actually book on, filled in with the
 * trip's cities, dates and group size. Nothing here talks to those sites;
 * it only builds URLs whose query formats were checked by hand.
 *
 * Affiliate parameters are added in one place, `withAffiliate`, from the API's AFFILIATES_JSON setting, when a
 * click goes through the API's GET /go/:linkId (see `goLinkId`). The functions that build links never add them.
 */

import { daysBetween } from "./dates";
import { HOTEL_SITE_CITY } from "./hotel-site-cities";

export type BookingProvider =
  | "tripcom"
  | "google-flights"
  | "booking"
  | "agoda"
  | "tripcom-hotels"
  | "airbnb"
  | "12go"
  | "klook"
  | "tripcom-trains"
  | "smartex"
  | "korail"
  | "trainline"
  | "omio"
  | "amtrak"
  | "viarail"
  | "hostelworld";

export interface BookingLink {
  provider: BookingProvider;
  label: string;
  url: string;
  /** One short line shown under the link, e.g. when tickets go on sale. */
  hint?: string;
}

export interface LinkCity {
  code: string;
  name: string;
  countryIso?: string | null;
}

export type LinkMode = "flight" | "hsr" | "train" | "road" | "boat" | "maglev" | "car" | "bus";

/** 12Go covers trains, buses and ferries across these countries. */
const TWELVE_GO = new Set(["TH", "VN", "KH", "LA", "MY", "SG", "ID", "PH", "MM", "JP", "KR", "TW", "CN", "HK", "MO", "IN", "LK", "NP"]);

/**
 * Europe and North America (Feature 14). Route and city pages checked on 2026-12-15: Trainline's
 * /en/train-times/{from}-to-{to} and Hostelworld's /hostels/{continent}/{country}/{city}/ open the right page.
 * Omio refuses automated checks and Amtrak and VIA Rail have no public search link, so those three open the
 * site's own search page.
 */
const TRAINLINE = new Set(["GB", "FR", "IT", "ES", "DE", "NL", "BE", "CH", "AT", "PT", "CZ", "PL", "DK", "SE"]);
const OMIO = new Set([
  ...TRAINLINE,
  "IE", "NO", "FI", "HU", "SK", "SI", "HR", "GR", "EE", "LV", "LT", "LU", "IS", "MT", "TR", "RO", "BG", "RS", "BA", "ME", "AL", "MK",
]);
/** Hostelworld's continent and country folders, by country. Great Britain's depend on the city (see HOSTELWORLD_GB). */
const HOSTELWORLD: Readonly<Record<string, string>> = {
  FR: "europe/france", IT: "europe/italy", ES: "europe/spain", PT: "europe/portugal", NL: "europe/netherlands", BE: "europe/belgium",
  DE: "europe/germany", AT: "europe/austria", CH: "europe/switzerland", CZ: "europe/czech-republic", HU: "europe/hungary",
  PL: "europe/poland", GR: "europe/greece", HR: "europe/croatia", IE: "europe/ireland", DK: "europe/denmark", SE: "europe/sweden",
  NO: "europe/norway", FI: "europe/finland", IS: "europe/iceland", EE: "europe/estonia", LV: "europe/latvia", LT: "europe/lithuania",
  SI: "europe/slovenia", MT: "europe/malta", TR: "europe/turkey", GB: "europe/england",
  US: "north-america/usa", CA: "north-america/canada", MX: "central-america/mexico",
};
const HOSTELWORLD_GB: Readonly<Record<string, string>> = { EDN: "europe/scotland", GLA: "europe/scotland" };
/** Where Hostelworld's city folder isn't the city's name. */
const HOSTELWORLD_CITY: Readonly<Record<string, string>> = { NYC: "new-york", KEF: "reykjavik", SEV: "seville" };

const slug = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

const qs = (params: Record<string, string | number | null | undefined>) =>
  Object.entries(params)
    .filter(([, v]) => v !== null && v !== undefined && v !== "")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join("&");

const people = (n: number | null | undefined) => Math.min(Math.max(Math.round(n ?? 1), 1), 9);

/** A date only when it looks like YYYY-MM-DD. */
const day = (d: string | null | undefined) => (d && /^\d{4}-\d{2}-\d{2}/.test(d) ? d.slice(0, 10) : null);

export function flightLinks(from: LinkCity, to: LinkCity, date: string | null | undefined, travellers: number): BookingLink[] {
  const d = day(date);
  const n = people(travellers);
  const tripcom = `https://www.trip.com/flights/showfarefirst?${qs({
    dcity: from.code.toLowerCase(),
    acity: to.code.toLowerCase(),
    ddate: d,
    triptype: "ow",
    class: "y",
    quantity: n,
    locale: "en-US",
    curr: "CAD",
  })}`;
  const words = `Flights from ${from.name} to ${to.name}${d ? ` on ${d}` : ""} one way ${n} adult${n === 1 ? "" : "s"}`;
  return [
    { provider: "tripcom", label: "Trip.com", url: tripcom },
    { provider: "google-flights", label: "Google Flights", url: `https://www.google.com/travel/flights?${qs({ q: words, curr: "CAD" })}` },
  ];
}

/**
 * Flights to or from home. The trip's home city is free text ("Toronto"), so
 * either end may be a plain name; Trip.com needs city codes, so it is offered
 * only when both ends have one (a known city, or three letters like YTO).
 */
export function homeFlightLinks(from: LinkCity | string, to: LinkCity | string, date: string | null | undefined, travellers: number): BookingLink[] {
  const city = (c: LinkCity | string) => (typeof c === "string" ? { code: c, name: c } : c);
  const a = city(from);
  const b = city(to);
  const links = flightLinks(a, b, date, travellers);
  const coded = (c: LinkCity) => /^[A-Za-z]{3}$/.test(c.code);
  return coded(a) && coded(b) ? links : links.filter((l) => l.provider !== "tripcom");
}

export function groundLinks(mode: LinkMode, from: LinkCity, to: LinkCity, date: string | null | undefined, travellers: number): BookingLink[] {
  const d = day(date);
  const links: BookingLink[] = [];
  const both = (iso: string) => from.countryIso === iso && to.countryIso === iso;
  const rail = mode === "hsr" || mode === "train" || mode === "maglev";
  if (rail && both("CN")) {
    links.push({
      provider: "tripcom-trains",
      label: "Trip.com trains",
      url: "https://www.trip.com/trains/china/?locale=en-US&curr=CAD",
      hint: "China rail tickets go on sale 15 days before travel.",
    });
  }
  if (rail && both("JP")) {
    links.push({
      provider: "smartex",
      label: "SmartEX (Shinkansen)",
      url: "https://smart-ex.jp/en/",
      hint: "Tokaido, Sanyo and Kyushu Shinkansen. Seats open a month ahead.",
    });
  }
  if (rail && both("KR")) {
    links.push({ provider: "korail", label: "Korail", url: "https://www.letskorail.com/", hint: "KTX tickets open a month ahead." });
  }
  const pair = (set: ReadonlySet<string>) => Boolean(from.countryIso && to.countryIso && set.has(from.countryIso) && set.has(to.countryIso));
  if (rail && pair(TRAINLINE)) {
    links.push({ provider: "trainline", label: "Trainline", url: `https://www.thetrainline.com/en/train-times/${slug(from.name)}-to-${slug(to.name)}` });
  }
  if ((rail || mode === "bus" || mode === "road" || mode === "boat") && pair(OMIO)) {
    links.push({ provider: "omio", label: "Omio", url: "https://www.omio.com/", hint: `Search ${from.name} to ${to.name} on Omio.` });
  }
  const northAmerica = new Set(["US", "CA"]);
  if (rail && pair(northAmerica) && (from.countryIso === "US" || to.countryIso === "US")) {
    links.push({ provider: "amtrak", label: "Amtrak", url: "https://www.amtrak.com/tickets/departure.html", hint: `Search ${from.name} to ${to.name} on Amtrak.` });
  }
  if (rail && both("CA")) {
    links.push({ provider: "viarail", label: "VIA Rail", url: "https://www.viarail.ca/en", hint: `Search ${from.name} to ${to.name} on VIA Rail.` });
  }
  if (from.countryIso && to.countryIso && TWELVE_GO.has(from.countryIso) && TWELVE_GO.has(to.countryIso)) {
    links.push({
      provider: "12go",
      label: "12Go",
      url: `https://12go.asia/en/travel/${slug(from.name)}/${slug(to.name)}?${qs({ date: d, people: people(travellers) })}`,
    });
  }
  return links;
}

/** Where to look for tickets for one hop, by how you plan to travel. */
export function travelLinks(mode: LinkMode, from: LinkCity, to: LinkCity, date: string | null | undefined, travellers: number): BookingLink[] {
  if (mode === "flight") return flightLinks(from, to, date, travellers);
  if (mode === "car") return [];
  return groundLinks(mode, from, to, date, travellers);
}

/**
 * Hotel searches for a stop: Booking.com everywhere, and Agoda and Trip.com (both stronger in Asia) for the cities
 * whose number on those sites is known (hotel-site-cities.ts). Booking.com takes the city's name; the other two only
 * take their own number for the city. Formats checked against the live pages on 2026-12-05.
 */
export function hotelLinks(
  city: LinkCity,
  checkIn: string | null | undefined,
  checkOut: string | null | undefined,
  travellers: number,
  rooms?: number | null,
): BookingLink[] {
  const n = people(travellers);
  const r = Math.min(Math.max(rooms ?? Math.ceil(n / 2), 1), n);
  const from = day(checkIn);
  const to = day(checkOut);
  const nights = from && to ? daysBetween(from, to) : 0;
  const links: BookingLink[] = [
    {
      provider: "booking",
      label: "Booking.com",
      url: `https://www.booking.com/searchresults.html?${qs({
        ss: `${city.name}`,
        checkin: from,
        checkout: to,
        group_adults: n,
        no_rooms: r,
        selected_currency: "CAD",
      })}`,
    },
  ];
  const site = HOTEL_SITE_CITY[city.code.toUpperCase()];
  if (site?.agoda) {
    // Agoda takes the first night and how many nights, not a check-out date.
    links.push({
      provider: "agoda",
      label: "Agoda",
      url: `https://www.agoda.com/search?${qs({ city: site.agoda, ...(nights > 0 ? { checkIn: from, los: nights } : {}), rooms: r, adults: n, currency: "CAD" })}`,
    });
  }
  if (site?.tripcom) {
    // Trip.com writes dates with slashes.
    links.push({
      provider: "tripcom-hotels",
      label: "Trip.com",
      url: `https://www.trip.com/hotels/list?${qs({
        city: site.tripcom,
        cityName: city.name,
        ...(nights > 0 ? { checkin: from!.replace(/-/g, "/"), checkout: to!.replace(/-/g, "/") } : {}),
        adult: n,
        crn: r,
        curr: "CAD",
        locale: "en-US",
      })}`,
    });
  }
  const hostels = hostelworldUrl(city);
  if (hostels) links.push({ provider: "hostelworld", label: "Hostelworld", url: hostels });
  return links;
}

/** Hostelworld's page for a city in Europe or North America, or null elsewhere. */
export function hostelworldUrl(city: LinkCity): string | null {
  const iso = city.countryIso?.toUpperCase();
  const folder = iso === "GB" ? (HOSTELWORLD_GB[city.code.toUpperCase()] ?? HOSTELWORLD.GB) : iso ? HOSTELWORLD[iso] : undefined;
  if (!folder) return null;
  return `https://www.hostelworld.com/hostels/${folder}/${HOSTELWORLD_CITY[city.code.toUpperCase()] ?? slug(city.name)}/`;
}

/**
 * "Search Airbnb" and "Search hotels" for an Area (or a whole city), with the stop's dates and group size.
 * Plain keyword searches on the sites' own search pages: no scraping, and nothing about individual listings is read
 * or shown by Gadaboo. The URLs built here carry no affiliate or tracking parameters; when AFFILIATES_JSON is set,
 * the click goes through the API's /go/ redirect, which adds the site's parameters there (`withAffiliate`).
 */
export function stayLinks(
  place: { area?: string | null; city: LinkCity },
  checkIn: string | null | undefined,
  checkOut: string | null | undefined,
  travellers: number,
  rooms?: number | null,
): BookingLink[] {
  const n = people(travellers);
  const where = place.area ? `${place.area}, ${place.city.name}` : place.city.name;
  const what = place.area ? place.area : place.city.name;
  const airbnb = `https://www.airbnb.com/s/${encodeURIComponent(where.replace(/,\s*/g, "--"))}/homes?${qs({
    checkin: day(checkIn),
    checkout: day(checkOut),
    adults: n,
    currency: "CAD",
  })}`;
  // An Area is searched by name, which only Booking.com takes.
  const hotels = hotelLinks({ ...place.city, name: where }, checkIn, checkOut, n, rooms)[0]!;
  return [
    { provider: "airbnb", label: `Search Airbnb`, url: airbnb, hint: `Opens Airbnb's own search for ${what}.` },
    { ...hotels, label: "Search hotels" },
  ];
}

export function activityLinks(city: LinkCity, what?: string | null): BookingLink[] {
  const query = what ? `${what} ${city.name}` : city.name;
  return [{ provider: "klook", label: "Klook", url: `https://www.klook.com/en-CA/search/result/?${qs({ query })}` }];
}

/* ------------------------------------------------------------------------------------------------------------------
 * Affiliate parameters and counted clicks (Feature 3, step 1).
 *
 * Which site each provider belongs to: one affiliate programme per site, so Trip.com's flights, hotels and trains
 * share one entry. AFFILIATES_JSON maps a site to the query parameters its programme asks for, e.g.
 *   {"booking": {"aid": "1234567"}, "tripcom": {"Allianceid": "1", "SID": "2"}, "klook": {"aid": "3"}}
 */
export const BOOKING_SITE: Readonly<Record<BookingProvider, string>> = {
  tripcom: "tripcom",
  "tripcom-hotels": "tripcom",
  "tripcom-trains": "tripcom",
  "google-flights": "google-flights",
  booking: "booking",
  agoda: "agoda",
  airbnb: "airbnb",
  "12go": "12go",
  klook: "klook",
  smartex: "smartex",
  korail: "korail",
  trainline: "trainline",
  omio: "omio",
  amtrak: "amtrak",
  viarail: "viarail",
  hostelworld: "hostelworld",
};
export type BookingSite = (typeof BOOKING_SITE)[BookingProvider];
export const BOOKING_SITES: readonly string[] = [...new Set(Object.values(BOOKING_SITE))];

/** What a click on a provider's link is for, as counted. */
export type BookingKind = "flight" | "stay" | "transport" | "activity";
export const BOOKING_KIND: Readonly<Record<BookingProvider, BookingKind>> = {
  tripcom: "flight",
  "google-flights": "flight",
  booking: "stay",
  agoda: "stay",
  "tripcom-hotels": "stay",
  airbnb: "stay",
  hostelworld: "stay",
  "12go": "transport",
  "tripcom-trains": "transport",
  smartex: "transport",
  korail: "transport",
  trainline: "transport",
  omio: "transport",
  amtrak: "transport",
  viarail: "transport",
  klook: "activity",
};

/** The only hosts each provider's links may point at. The /go/ redirect refuses anything else. */
export const BOOKING_HOSTS: Readonly<Record<BookingProvider, readonly string[]>> = {
  tripcom: ["www.trip.com"],
  "tripcom-hotels": ["www.trip.com"],
  "tripcom-trains": ["www.trip.com"],
  "google-flights": ["www.google.com"],
  booking: ["www.booking.com"],
  agoda: ["www.agoda.com"],
  airbnb: ["www.airbnb.com"],
  "12go": ["12go.asia"],
  klook: ["www.klook.com"],
  smartex: ["smart-ex.jp"],
  korail: ["www.letskorail.com"],
  trainline: ["www.thetrainline.com"],
  omio: ["www.omio.com"],
  amtrak: ["www.amtrak.com"],
  viarail: ["www.viarail.ca"],
  hostelworld: ["www.hostelworld.com"],
};

export const isBookingProvider = (p: unknown): p is BookingProvider => typeof p === "string" && Object.hasOwn(BOOKING_HOSTS, p);

/** Whether `url` is an https address on one of the provider's own hosts (no user info, no other port). */
export function isBookingUrl(provider: BookingProvider, url: string): boolean {
  const m = /^https:\/\/([a-z0-9.-]+)(\/[^\s]*)?$/i.exec(url);
  if (!m || m[2]?.startsWith("//")) return false;
  return BOOKING_HOSTS[provider].includes(m[1]!.toLowerCase());
}

/** Site -> query parameters, as AFFILIATES_JSON holds them. */
export type Affiliates = Readonly<Record<string, Readonly<Record<string, string>>>>;

/** A query part's name, decoded; a malformed escape (like "%E0") is compared as written. */
function paramName(part: string): string {
  const raw = part.split("=")[0]!;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * The one place affiliate parameters are added: the provider's site's parameters from `affiliates`, set on the
 * link's query (replacing a parameter of the same name). With no entry for the site the URL comes back unchanged.
 */
export function withAffiliate(provider: BookingProvider, url: string, affiliates: Affiliates | null | undefined): string {
  const params = affiliates?.[BOOKING_SITE[provider]];
  if (!params || !Object.keys(params).length) return url;
  const hashAt = url.indexOf("#");
  const hash = hashAt >= 0 ? url.slice(hashAt) : "";
  const base = hashAt >= 0 ? url.slice(0, hashAt) : url;
  const queryAt = base.indexOf("?");
  const path = queryAt >= 0 ? base.slice(0, queryAt) : base;
  const query = queryAt >= 0 ? base.slice(queryAt + 1) : "";
  const names = new Set(Object.keys(params));
  const kept = query.split("&").filter((p) => p && !names.has(paramName(p)));
  const added = Object.entries(params).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
  return `${path}?${[...kept, ...added].join("&")}${hash}`;
}

/**
 * A /go/ link id: the provider, the link and the trip, as base64url JSON. It is not signed on purpose: the web
 * builds links in the browser (and offline), with no secret to sign with. Safety comes from the API checking the
 * address against BOOKING_HOSTS before redirecting, so the id can't send anyone anywhere else; the trip id is only
 * used to count clicks, never to read anything. No user data goes in it.
 */
export interface GoLink {
  provider: BookingProvider;
  url: string;
  tripId?: string | null;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const TRIP_ID = /^[A-Za-z0-9_-]{1,64}$/;

function toBase64Url(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 3) {
    const [a, b, c] = [text.charCodeAt(i), text.charCodeAt(i + 1), text.charCodeAt(i + 2)];
    const n = (a << 16) | ((b || 0) << 8) | (c || 0);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]!;
    if (i + 1 < text.length) out += B64[(n >> 6) & 63]!;
    if (i + 2 < text.length) out += B64[n & 63]!;
  }
  return out;
}

function fromBase64Url(id: string): string | null {
  if (!/^[A-Za-z0-9_-]*$/.test(id) || id.length % 4 === 1) return null;
  let out = "";
  for (let i = 0; i < id.length; i += 4) {
    const chunk = id.slice(i, i + 4);
    const n = [...chunk].reduce((acc, ch, j) => acc | (B64.indexOf(ch) << (18 - 6 * j)), 0);
    out += String.fromCharCode((n >> 16) & 255);
    if (chunk.length > 2) out += String.fromCharCode((n >> 8) & 255);
    if (chunk.length > 3) out += String.fromCharCode(n & 255);
  }
  return out;
}

/** The id for GET /go/:linkId. Links are ASCII (their query parts are percent-encoded). */
export function goLinkId(link: GoLink): string {
  const body: { p: string; u: string; t?: string } = { p: link.provider, u: link.url };
  if (link.tripId && TRIP_ID.test(link.tripId)) body.t = link.tripId;
  return toBase64Url(JSON.stringify(body));
}

/** Reads a /go/ link id back, or null when it is malformed or points anywhere but the provider's own site. */
export function readGoLinkId(id: string): (GoLink & { kind: BookingKind }) | null {
  if (id.length > 4096) return null;
  const text = fromBase64Url(id);
  if (!text || !/^[\x20-\x7e]*$/.test(text)) return null;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (!body || typeof body !== "object") return null;
  const { p, u, t } = body as { p?: unknown; u?: unknown; t?: unknown };
  if (!isBookingProvider(p) || typeof u !== "string" || !isBookingUrl(p, u)) return null;
  if (t !== undefined && (typeof t !== "string" || !TRIP_ID.test(t))) return null;
  return { provider: p, url: u, tripId: t ?? null, kind: BOOKING_KIND[p] };
}
