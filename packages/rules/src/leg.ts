/**
 * The Leg estimate: how long and how much it takes to travel between two places, for the Trip's travellers and
 * Cabin. The one place Gadaboo answers that question: the planner's travel tool, trip setup's Flights step, the
 * Estimate, "Best way here" and the order suggestion all ask here.
 *
 * Evidence beats the formula. For cost, best first: a booked Leg's price, a price a person entered on a Leg, the
 * Stop's entered cost, a Live fare, a Link, then the formula. For time: the Legs' durations, a Link, then the
 * formula. Only booked or entered money is Known money. Tickets are used exactly; modelled, Link and Live-fare
 * flight prices are economy and scaled by the Cabin.
 *
 * Figures are door to door. Rounding happens here, once: minutes to the nearest 5, modelled, Link and fare costs to
 * the nearest 5 CAD (at least 5).
 */
import { priceLevel } from "./estimate";
import { HOUR_VALUE_CAD, distanceKm, possibleModes, type KnownLink, type PlaceFacts, type TravelMode, type TravelPriority } from "./travel";
import type { ArriveMode } from "./types";

/** A place a Leg leaves from or arrives at. Without its hubs on record, no mode counts as possible. */
export interface LegPlace {
  lat: number;
  lon: number;
  /** Ground fares follow the price level of the country you arrive in. */
  countryIso?: string | null;
  code?: string | null;
  name?: string | null;
  airport?: boolean;
  hsr?: boolean;
  rail?: boolean;
}

/** A Leg already on the trip, as evidence: its mode, status and price, and who set the price. */
export interface LegTicket {
  mode?: string | null;
  status?: string | null;
  /** Per person, CAD. */
  priceCad?: number | null;
  /** Set when the daily flight snapshot filled the price in (a Live fare); null when a person typed it. */
  priceSource?: string | null;
  /** Ride time, minutes. */
  durationMin?: number | null;
}

/** A stored Live fare for the pair's airports. Sample (demo) fares are never evidence. */
export interface LegFare {
  priceCad: number;
  asOf: string;
  sample: boolean;
}

/** What is known about travelling between the two places, besides the formula. Pass `{}` when nothing is. */
export interface LegEvidence {
  /** Legs already on the trip for this journey (a Stop's Legs in, or the Legs home). */
  legs?: readonly LegTicket[];
  /** A figure someone entered for this journey (a Stop's arriveCostCad), per person. */
  enteredCad?: number | null;
  fare?: LegFare | null;
  links?: readonly KnownLink[];
  /**
   * The mode the Legs and the entered figure describe: the Stop's arrive mode. Without it, the Legs' own mode
   * (flight when any Leg flies); an entered figure with neither applies to every option.
   */
  mode?: ArriveMode | null;
}

export type LegCostSource = "booked" | "entered" | "fare" | "link" | "formula" | "distance";
export type LegTimeSource = "leg" | "link" | "formula" | "distance";

export interface LegOption {
  mode: TravelMode;
  /** How the Stop's arrival mode should be set if this option is used. */
  arriveMode: ArriveMode;
  /** Door to door, including getting to and through the Hub. */
  minutes: number;
  /** On the plane (with taxiing), train, boat or road only. */
  rideMinutes: number;
  perPersonCad: number;
  /** What the whole group pays (differs from per person × travellers only for cars). */
  groupCad: number;
  cost: { source: LegCostSource; known: boolean };
  time: { source: LegTimeSource };
  /** Whether the group can travel this way between these places. */
  possible: boolean;
  note: string;
  recommended?: boolean;
}

export interface LegQuote {
  km: number;
  /** Every possible way, best first for the priority. Never empty. */
  options: LegOption[];
  best: LegOption;
  /** The option for one mode, possible or not ("road" is the better of bus and car). */
  as(mode: TravelMode | ArriveMode): LegOption;
}

export interface LegContext {
  travellers: number;
  /** The Cabin level: 1 economy, 2 premium economy, 3 business, 4 first. */
  cabin: number;
  evidence: LegEvidence;
  priority?: TravelPriority;
  /**
   * The group drives its own car, so a car costs fuel and tolls only: no rental and no one-way fee. True for the
   * drive from and to home on a stay or a day trip.
   */
  ownCar?: boolean;
}

/**
 * What a cabin costs against economy on the same flight. Rough multiples from published fares on long-haul routes
 * (premium economy about 1.7x, business about 3.8x, first about 6.5x economy); short flights narrow the gap, so
 * this overstates them a little.
 */
export const FLIGHT_CLASS_FACTOR: readonly [number, number, number, number] = [1, 1.7, 3.8, 6.5];
export const flightClassFactor = (level: number): number => FLIGHT_CLASS_FACTOR[Math.min(4, Math.max(1, Math.round(level))) - 1]!;

const MODES: readonly TravelMode[] = ["flight", "hsr", "train", "bus", "car", "boat"];
const ARRIVE_FOR: Record<TravelMode, ArriveMode> = { flight: "flight", hsr: "hsr", train: "train", bus: "road", car: "road", boat: "boat" };
/** Leg and Link modes as travel modes. */
const MODE_FOR: Record<string, TravelMode> = { flight: "flight", hsr: "hsr", train: "train", maglev: "train", road: "bus", boat: "boat" };
/** Getting to and through the Hub: airport time, or getting to the station and boarding. */
const HUB_MINUTES: Record<TravelMode, number> = { flight: 150, hsr: 50, train: 45, bus: 30, car: 30, boat: 45 };
/** A flight's ride time includes taxiing, on top of the air time a timetable, Leg or Link gives. */
export const FLIGHT_TAXI_MINUTES = 25;
const TAXI_MINUTES = FLIGHT_TAXI_MINUTES;
/** Fuel and tolls per km of road for one car, CAD: about 8 L/100 km at about 1.6 CAD a litre, plus a little for tolls. */
export const OWN_CAR_CAD_PER_KM = 0.14;
/** Getting to a nearby airport when the place has no airport or station on record. */
const NEARBY_HUB_MINUTES = 120;
/** Closer than this, the two places are the same. */
const SAME_PLACE_KM = 1;

const round5 = (n: number) => Math.max(5, Math.round(n / 5) * 5);
const roundMin = (n: number) => Math.round(n / 5) * 5;
const cents = (n: number) => Math.round(n * 100) / 100;

const isTicket = (l: LegTicket) => l.priceCad != null && (l.status === "booked" || !l.priceSource);
const isLiveFare = (l: LegTicket) => l.priceCad != null && !isTicket(l);

/**
 * What the Legs' tickets add up to, per person, and whether every priced ticket is booked; null when no Leg has a
 * ticket price. A Live fare on a Leg is not a ticket.
 */
export function ticketTotal(legs: readonly LegTicket[] | undefined): { cad: number; source: "booked" | "entered" } | null {
  const tickets = (legs ?? []).filter(isTicket);
  if (!tickets.length) return null;
  return {
    cad: cents(tickets.reduce((n, l) => n + (l.priceCad as number), 0)),
    source: tickets.every((l) => l.status === "booked") ? "booked" : "entered",
  };
}

/** One economy fare at United States prices, per person. Ground and sea fares are scaled by the arrival country later. */
function modelledCost(mode: TravelMode, km: number, travellers: number, ownCar = false): { perPerson: number; group: number; cars?: number; days?: number } {
  const d = Math.max(0, km);
  if (mode === "car" && ownCar) {
    // Fuel and tolls, per car of five.
    const cars = Math.max(1, Math.ceil(travellers / 5));
    const group = cars * d * 1.3 * OWN_CAR_CAD_PER_KM;
    return { perPerson: group / travellers, group, cars };
  }
  switch (mode) {
    // A base, then per km, cheaper per km on long hauls.
    case "flight": {
      const fare = 40 + 0.1 * Math.min(d, 1500) + 0.085 * Math.max(0, d - 1500);
      return { perPerson: fare, group: fare * travellers };
    }
    case "hsr":
      return { perPerson: 10 + 0.28 * d, group: (10 + 0.28 * d) * travellers };
    case "train":
      return { perPerson: 5 + 0.12 * d, group: (5 + 0.12 * d) * travellers };
    case "boat":
      return { perPerson: 15 + 0.3 * d, group: (15 + 0.3 * d) * travellers };
    case "bus":
      return { perPerson: 5 + 0.1 * d, group: (5 + 0.1 * d) * travellers };
    case "car": {
      // Daily rental, fuel and tolls, and a one-way drop-off fee on longer trips, per car of five.
      const roadKm = d * 1.3;
      const cars = Math.max(1, Math.ceil(travellers / 5));
      const days = Math.max(1, Math.ceil(roadKm / 70 / 8));
      const group = cars * (days * 70 + roadKm * 0.14 + (roadKm > 150 ? 60 : 0));
      return { perPerson: group / travellers, group, cars, days };
    }
  }
}

/** Ride minutes by the formula. */
function modelledRide(mode: TravelMode, km: number): number {
  switch (mode) {
    case "flight":
      return TAXI_MINUTES + (km / 750) * 60;
    case "hsr":
      return ((km * 1.15) / 220) * 60;
    case "train":
      return ((km * 1.2) / 75) * 60;
    case "bus":
      return ((km * 1.3) / 55) * 60;
    case "car":
      return ((km * 1.3) / 70) * 60;
    case "boat":
      return (km / 30) * 60;
  }
}

function modelledNote(mode: TravelMode, km: number, travellers: number, from: LegPlace, to: LegPlace, minutes: number, ownCar = false): string {
  if (mode === "car" && ownCar) {
    const { cars = 1 } = modelledCost("car", km, travellers, true);
    return `About ${Math.round(km * 1.3)} km by road in your own ${cars === 1 ? "car" : `${cars} cars`}: fuel and tolls.`;
  }
  switch (mode) {
    case "flight":
      return `About ${Math.max(1, Math.round((km / 750) * 10) / 10)} h in the air; door to door includes about 2.5 h at airports.`;
    case "hsr":
      return "City-centre stations; allow about 50 min to get to the station and board.";
    case "train":
      return `Regular or sleeper train.${minutes > 8 * 60 ? " Overnight sleeper trains can save a hotel night." : ""}`;
    case "bus":
      return `About ${Math.round(km * 1.3)} km by road.`;
    case "car": {
      const { cars = 1, days = 1 } = modelledCost("car", km, travellers);
      const countries = from.countryIso && to.countryIso && from.countryIso !== to.countryIso ? `${from.countryIso} and ${to.countryIso}` : (to.countryIso ?? from.countryIso ?? "each country");
      return `${cars} car${cars === 1 ? "" : "s"} for ${travellers}, ${days} day${days === 1 ? "" : "s"}, fuel and a one-way fee included. Check the international driving permit rules for ${countries}.`;
    }
    case "boat":
      return "Ferry or boat transfer.";
  }
}

const facts = (p: LegPlace): PlaceFacts => ({
  code: p.code ?? "",
  name: p.name ?? p.code ?? "",
  countryIso: p.countryIso ?? "",
  lat: p.lat,
  lon: p.lon,
  airport: p.airport === true,
  hsr: p.hsr === true,
  rail: p.rail === true || p.hsr === true,
});

function check(name: string, n: number) {
  if (!Number.isFinite(n)) throw new RangeError(`quoteLeg: ${name} must be a finite number, got ${n}`);
}

/** The mode the Legs and the entered figure describe. */
function evidenceMode(e: LegEvidence): TravelMode | null {
  if (e.mode) return e.mode === "road" ? "bus" : e.mode;
  const legs = e.legs ?? [];
  if (!legs.length) return null;
  if (legs.some((l) => l.mode === "flight")) return "flight";
  return MODE_FOR[legs[0]!.mode ?? ""] ?? null;
}

/** How long and how much between two places, by every mode, best first. */
export function quoteLeg(from: LegPlace, to: LegPlace, ctx: LegContext): LegQuote {
  for (const [name, n] of [["from.lat", from.lat], ["from.lon", from.lon], ["to.lat", to.lat], ["to.lon", to.lon], ["travellers", ctx.travellers], ["cabin", ctx.cabin]] as const) check(name, n);
  const travellers = Math.max(1, Math.round(ctx.travellers));
  const cabin = flightClassFactor(ctx.cabin);
  const priority = ctx.priority ?? "balanced";
  const evidence = ctx.evidence;
  const km = distanceKm(from, to);
  const same = km < SAME_PLACE_KM;
  const level = priceLevel(to.countryIso ?? "").level;
  const possible = new Set<TravelMode>(same ? ["bus"] : possibleModes(facts(from), facts(to), km));

  // The Links, one per mode; the Legs' tickets, Live fares and durations, for the mode they describe.
  const links = new Map<TravelMode, KnownLink>();
  for (const l of evidence.links ?? []) {
    const mode = MODE_FOR[l.mode];
    if (mode && !links.has(mode)) links.set(mode, l);
  }
  // On the road in their own car, what the group entered or booked for the road is for the car, not a bus.
  const roadMode = evidenceMode(evidence);
  const legMode = ctx.ownCar && roadMode === "bus" ? "car" : roadMode;
  const legs = evidence.legs ?? [];
  const tickets = ticketTotal(legs);
  const entered = evidence.enteredCad ?? null;
  const liveLegs = legs.filter(isLiveFare);
  const liveFare = liveLegs.length
    ? liveLegs.reduce((n, l) => n + (l.priceCad as number), 0)
    : evidence.fare && !evidence.fare.sample && Number.isFinite(evidence.fare.priceCad)
      ? evidence.fare.priceCad
      : null;
  const timed = legs.filter((l) => l.durationMin != null);
  const legRide = timed.length ? timed.reduce((n, l) => n + (l.durationMin as number), 0) : null;

  const build = (mode: TravelMode): LegOption => {
    const link = links.get(mode);
    const mine = legMode === mode;
    const flight = mode === "flight";
    const scale = (n: number) => (flight ? n * cabin : n);

    // Time: the Legs' durations, a Link, then the formula. A timetable's flight time is air time.
    let ride: number;
    let timeSource: LegTimeSource;
    if (same) [ride, timeSource] = [0, "formula"];
    else if (mine && legRide != null) [ride, timeSource] = [legRide + (flight ? TAXI_MINUTES : 0), "leg"];
    else if (link?.minutes != null) [ride, timeSource] = [link.minutes + (flight ? TAXI_MINUTES : 0), "link"];
    else [ride, timeSource] = [modelledRide(mode, km), "formula"];
    const minutes = same ? 0 : roundMin(ride + HUB_MINUTES[mode]);

    // Cost: tickets, the entered figure, a Live fare, a Link, then the formula.
    const model = modelledCost(mode, km, travellers, ctx.ownCar);
    let perPerson: number;
    let group: number;
    let source: LegCostSource;
    if (mine && tickets) [perPerson, group, source] = [tickets.cad, cents(tickets.cad * travellers), tickets.source];
    else if (entered != null && (mine || legMode === null)) [perPerson, group, source] = [entered, cents(entered * travellers), "entered"];
    else if (flight && liveFare != null) {
      perPerson = round5(scale(liveFare));
      [group, source] = [perPerson * travellers, "fare"];
    } else if (link?.costCad != null) {
      perPerson = round5(scale(link.costCad));
      [group, source] = [perPerson * travellers, "link"];
    } else if (same) [perPerson, group, source] = [0, 0, "formula"];
    else {
      const ground = mode === "flight" || mode === "car" ? 1 : level;
      if (mode === "car") {
        group = round5(model.group);
        perPerson = round5(model.group / travellers);
      } else {
        perPerson = round5(scale(model.perPerson * ground));
        group = perPerson * travellers;
      }
      source = "formula";
    }

    const evidenced = (mine && (tickets !== null || legRide !== null)) || (flight && liveFare != null) || link !== undefined;
    const note = same
      ? "The same place: no travel needed."
      : link?.note
        ? `${link.note}${flight ? " (plus airport time)" : ""}`
        : modelledNote(mode, km, travellers, from, to, minutes, ctx.ownCar);
    return {
      mode,
      arriveMode: ARRIVE_FOR[mode],
      minutes,
      rideMinutes: same ? 0 : roundMin(ride),
      perPersonCad: perPerson,
      groupCad: group,
      cost: { source, known: source === "booked" || source === "entered" },
      time: { source: timeSource },
      possible: possible.has(mode) || evidenced,
      note,
    };
  };

  const all = new Map(MODES.map((m) => [m, build(m)]));
  let options = [...all.values()].filter((o) => o.possible);
  if (!options.length) {
    // No known way (a place whose airports and stations aren't on record): fly from a nearby airport, with about
    // two hours more to get there, rather than call it free or impossible.
    const f = all.get("flight")!;
    const viaHub: LegOption = {
      ...f,
      minutes: f.minutes + NEARBY_HUB_MINUTES,
      cost: f.cost.source === "formula" ? { source: "distance", known: false } : f.cost,
      time: { source: "distance" },
      possible: true,
      note: `No airport or station on record here: fly from a nearby airport, about 2 h more to get there. ${f.note}`,
    };
    all.set("flight", viaHub);
    options = [viaHub];
  }

  const score = (o: LegOption) =>
    priority === "fastest" ? o.minutes : priority === "cheapest" ? o.perPersonCad : o.perPersonCad + (o.minutes / 60) * HOUR_VALUE_CAD;
  options.sort((x, y) => score(x) - score(y) || x.minutes - y.minutes);
  options = options.map((o, i) => ({ ...o, recommended: i === 0 }));
  const best = options[0]!;
  const listed = new Map(options.map((o) => [o.mode, o]));
  const pick = (mode: TravelMode) => listed.get(mode) ?? all.get(mode)!;

  return {
    km: Math.round(km),
    options,
    best,
    as(mode) {
      if (mode !== "road") return pick(mode);
      // Their own car when the group drives one; tickets for the road are on the bus option; else the better of bus
      // and car.
      if (ctx.ownCar) return pick("car");
      if (legMode === "bus") return pick("bus");
      return options.find((o) => o.mode === "bus" || o.mode === "car") ?? pick("bus");
    },
  };
}
