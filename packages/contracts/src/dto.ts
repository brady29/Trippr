import type { ArriveMode, Budget, TripShape, TripEstimate, Check, CheckLevel, EventCheck, PlaceStatus, VisaRule, VisaSummary, When } from "@gadaboo/rules";
import type { BestTime, GoodFor, PriceLevel } from "./catalogue";
import type { Leg, StopStay } from "./explorer";
import type { Cover } from "./media";
import type { Role } from "./schemas";

/** Every error response uses this one shape. */
export interface ApiError {
  error: { code: ErrorCode; message: string; details?: unknown };
}

export type ErrorCode =
  | "bad_request"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "version_conflict"
  /** 409: something else is already doing this (e.g. trip setup is running). */
  | "conflict"
  | "invite_expired"
  | "unavailable"
  | "rate_limited"
  /** Today's AI allowance for this person is used up (see AiLimitDetails). */
  | "ai_limit"
  /** Gadaboo's daily AI budget is spent: guests and non-members are paused. */
  | "ai_busy"
  /** An upload was refused: wrong type, too big, too many files or too many pages. */
  | "file_rejected"
  /** A guest tried something that needs an account (inviting, calendar feeds, the inbox address, Telegram, sharing). */
  | "sign_up_needed"
  | "internal";

/**
 * The name an account has until someone gives it one (a Clerk account with no name on it, say). The API writes the
 * same word in users/upsert.cypher; the app greets nobody by it.
 */
export const PLACEHOLDER_NAME = "Traveller";

export interface Me {
  id: string;
  name: string;
  email?: string | null;
  /** Chosen once after signing up; null until then. */
  username?: string | null;
  /** username@the inbox domain, where they email bookings; null without a username or on a deployment without one. */
  inboxAddress?: string | null;
  isDemo?: boolean;
  /** A guest account on this device (spec feature 2): nothing is kept unless they sign up. */
  guest?: boolean;
  /** When the guest account was made, for the banner's "deleted after 30 days" note. */
  guestSince?: string | null;
}

export interface AuthToken {
  token: string;
  user: Me;
}

export interface TripRef {
  id: string;
  name: string;
  startDate: string;
  /** A tour of several places, a stay in one, or a day trip. Unset (older trips) is a tour. */
  shape?: TripShape | null;
  homeCity?: string | null;
  /** Number of people travelling; 1 when not set. */
  travellers?: number | null;
  /** The latest the group can be home (trip setup's date range); routes ending later get a check. */
  latestReturn?: string | null;
  /** The group's budget per person in CAD; routes over it get ways back under. */
  budgetPerPerson?: number | null;
  /** How comfortable the group wants to travel, 1 (cheapest) to 5, for the cost estimate. Unset means 3. */
  styleStay?: number | null;
  styleFood?: number | null;
  styleActivities?: number | null;
  /** Cabin class for flights, 1 economy to 4 first. Unset means economy. */
  styleFlight?: number | null;
  /** The home city when it was picked from the list, and where it is (flights from home are estimated from it). */
  homeCityCode?: string | null;
  homeLat?: number | null;
  homeLon?: number | null;
  /** How the group answered the budget question: an amount, flexible, or not sure yet. */
  budgetMode?: "set" | "flexible" | "unknown" | null;
  /** When an owner put the trip away, if they did. An archived trip is kept whole; it is only off the list of trips. */
  archivedAt?: string | null;
}

export interface TripListItem extends TripRef {
  role: Role;
  routeCount: number;
  /** The live demo's trip: the demo sign-in opens it, so it can't be deleted. */
  demo?: boolean;
}

export interface Member {
  id: string;
  name: string;
  role: Role;
}

export interface RouteRef {
  id: string;
  name: string;
  tags: string[];
  isCurrent: boolean;
  version: number;
  createdAt: string;
  derivedFrom?: { id: string; name: string } | null;
}

export interface RouteSummary extends RouteRef {
  stopCount: number;
  totalNights: number;
  returnDate: string;
  checksLevel: CheckLevel;
  cities: string[];
  /** What is booked or entered so far, per person in CAD (stay + travel + planned activities). */
  perPersonCad: number;
  /** A rough cost for the whole trip per person in CAD: the known amounts plus a model for the rest. */
  estimatePerPersonCad: number;
}

export interface TripDetail {
  trip: TripRef;
  role: Role;
  members: Member[];
  routes: RouteSummary[];
}

export interface Invite {
  token: string;
  role: Role;
  expiresAt: string;
  url: string;
}

export interface InvitePreview {
  trip: TripRef;
  role: Role;
  expiresAt: string;
  expired: boolean;
}

export interface Country {
  iso: string;
  name: string;
  visaRule?: VisaRule | null;
  /** Colour used for this country on the timeline. */
  color?: string | null;
}

/** A town found by name on OpenStreetMap; `cityCode` is set when Gadaboo already has it as a city. */
export interface TownResult {
  name: string;
  lat: number;
  lon: number;
  countryIso: string;
  countryName: string | null;
  region: string | null;
  population: number | null;
  osmId: string | null;
  cityCode: string | null;
}

export interface City {
  code: string;
  name: string;
  lat: number;
  lon: number;
  countryIso: string;
  countryName: string;
  /** IANA time zone, e.g. "Asia/Tokyo". */
  tz?: string | null;
  /** The city's cover photo (Wikidata P18 or its Wikivoyage banner); absent until one is known. */
  cover?: Cover | null;
  /**
   * How much Gadaboo knows about the city: "full" when the data pipeline has curated places, stays and areas there,
   * "basic" for the rest of the world (ideas looked up on Wikidata only). Shown as "Full guide" or "Basic".
   */
  guide?: CityGuide;
}

export type CityGuide = "full" | "basic";

export interface ActivityRef {
  id: string;
  title: string;
  when?: When | null;
  costCad?: number | null;
  /** Planned day within the stop, 1 = the arrival day. */
  day?: number | null;
  /** Local start time at the stop, "HH:MM". */
  startTime?: string | null;
  durationMin?: number | null;
  /** The place's cover photo (the catalogue's Wikidata P18); absent when there is none yet. */
  cover?: Cover | null;
}

export interface Activity extends ActivityRef {
  /** Text to search on Google Maps for this place, when it differs from the title. */
  mapsQuery?: string | null;
  /** Where the idea came from: a video, an article, a booking page. */
  url?: string | null;
  tags: string[];
  cityCode: string;
  cityName: string;
  countryIso?: string | null;
  /** The place's own site, its ticket page and its reservation page. */
  website?: string | null;
  ticketUrl?: string | null;
  reserveUrl?: string | null;
  /** A Google Maps link someone shared for this place. */
  mapsUrl?: string | null;
  /** The pin, once the lookup or a person has placed it (OpenStreetMap or by hand). */
  lat?: number | null;
  lon?: number | null;
  address?: string | null;
  placeStatus?: PlaceStatus;
  votes: number;
  /** How many members said yes and no. Counts only: who voted what is never shared. */
  ups?: number;
  downs?: number;
  myVote: -1 | 0 | 1;
  commentCount: number;
  /** True for places loaded from the data pipeline's catalogue rather than written by the group. */
  catalogue?: boolean;
  /** The catalogue's category (viewpoint, museum, ...). */
  category?: string | null;
  /** Ranking score and rank in the city, 1 = best (catalogue places). */
  score?: number | null;
  rank?: number | null;
  /** False once a newer bundle stopped listing the place: "no longer listed". Planned and voted places stay. */
  listed?: boolean;
  nameLocal?: string | null;
  phone?: string | null;
  openingHours?: string | null;
  /** Where a catalogue place comes from: each source record with its licence. */
  sources?: ActivitySource[];
  /** What the LLM enrichment stage added; absent on hand-written activities and places it has not covered. */
  enrichment?: ActivityEnrichment;
}

/** AI-written fields of a catalogue place (pipelines enrich stage). Every field may be null: the model says nothing it cannot support. */
export interface ActivityEnrichment {
  /** Taxonomy categories the model chose (museum, viewpoint, ...). Not the colour tags in `tags`. */
  tags: string[];
  /** One line; null when there is none. Shown with `aiLabel`. */
  summary: string | null;
  /** True when `summary` was written by a model: the app must say so. */
  summaryAi: boolean;
  /** The sentence to show beside the summary, e.g. "Summary written by AI from Wikidata and Wikivoyage". */
  aiLabel: string | null;
  /** Typical visit, in minutes. */
  durationMin: number | null;
  bestTime: BestTime | null;
  indoor: boolean | null;
  priceLevel: PriceLevel | null;
  goodFor: GoodFor[];
  /** A suggested readable name. Only ever a subtitle, and only when `isGenericName`; never the title. */
  displayName: string | null;
  isGenericName: boolean;
  model: string | null;
  enrichedAt: string | null;
}

export interface ActivitySource {
  /** Source id from the registry, e.g. "overture". */
  source: string;
  /** The record's id in that source. */
  sourceId: string;
  licence: string;
}

export interface LibraryActivity extends Activity {
  /** Routes in this trip whose stops plan this activity. */
  plannedIn: { routeId: string; routeName: string; stopId: string }[];
}

/** What "Find on map" did. */
export interface PlaceLookupResult {
  activity: LibraryActivity;
  outcome: "placed" | "check" | "not_found" | "skipped";
}

export interface StopActivity extends Activity {
  planned: boolean;
}

export interface StopView {
  id: string;
  order: number;
  nights: number;
  arriveMode: ArriveMode;
  arriveNote?: string | null;
  notes?: string | null;
  /** Accommodation per person per night in CAD, when estimated. */
  stayCadPerNight?: number | null;
  /** Per-person cost of getting here in CAD, when estimated. */
  arriveCostCad?: number | null;
  arrive: string;
  depart: string;
  city: City;
  country: Country;
  planned: ActivityRef[];
  /** How this stop is reached: chained ticket segments between hubs, in order. */
  legs: Leg[];
  /** Hotels shortlisted, chosen or booked for this stop. */
  stays: StopStay[];
}

export interface RouteChecks {
  level: CheckLevel;
  totalNights: number;
  returnDate: string;
  checks: Check[];
  visa: VisaSummary[];
  events: EventCheck[];
}

export interface RouteView {
  route: RouteRef & { tripId: string };
  trip: TripRef;
  role: Role;
  stops: StopView[];
  /** Tickets home after the last stop. A booked one fixes the home date. */
  homeLegs: Leg[];
  checks: RouteChecks;
  /** Kept for compatibility: the planned-activities part of the budget, per person. */
  plannedCostCad: number;
  /** What is booked or entered so far: a floor, with gaps counted as zero. */
  budget: Budget;
  /** A rough cost for the whole trip: the known amounts plus a modelled figure for the rest. */
  estimate: TripEstimate;
}

export interface StopLibrary {
  stopId: string;
  cityCode: string;
  activities: StopActivity[];
}

export interface Comment {
  id: string;
  text: string;
  at: string;
  author: { id: string; name: string };
}

export interface CompareResult {
  a: RouteSummary;
  b: RouteSummary;
  shared: string[];
  onlyA: string[];
  onlyB: string[];
  nightsByCountry: { country: string; iso: string; a: number; b: number }[];
  /** Planned in B but not in A. */
  activitiesGained: ActivityRef[];
  /** Planned in A but not in B. */
  activitiesLost: ActivityRef[];
  budget: { a: Budget; b: Budget };
  /** Each side's whole-trip estimate, at the trip's saved style. */
  estimate: { a: TripEstimate; b: TripEstimate };
}

export interface PathLeg {
  from: string;
  to: string;
  mode: string;
  minutes?: number | null;
  costCad?: number | null;
  source?: string | null;
  asOf?: string | null;
}

export interface PathResult {
  found: boolean;
  by: "hops" | "minutes" | "costCad";
  railOnly: boolean;
  cities: City[];
  legs: PathLeg[];
  totalMinutes: number | null;
  totalCostCad: number | null;
}

export interface Health {
  ok: boolean;
  db: "up" | "down";
  dialect: string;
}
