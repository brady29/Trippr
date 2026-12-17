/** How a traveller arrives at a stop. */
export type ArriveMode = "flight" | "hsr" | "train" | "road" | "boat";

export const ARRIVE_MODES: readonly ArriveMode[] = ["flight", "hsr", "train", "road", "boat"];

/** Rail modes draw as solid lines on the map; flights are dashed. */
export const RAIL_MODES: readonly ArriveMode[] = ["hsr", "train"];

/** What a traveller needs to get into a country. Absent on older data, which only held visa-free rules. */
export type EntryKind = "visa-free" | "eta" | "e-visa" | "visa-on-arrival" | "visa-required";

/**
 * A country's entry rule for tourists, stored as JSON on the Country node. The seeded rules are for Canadian
 * passports (`passport: "CA"`), each with the page it was read from and the day it was checked.
 */
export interface VisaRule {
  /** Maximum days per entry, counting the arrival and departure days (visa-free, or what the visa gives). */
  visaFreeDays: number;
  /** Last date (inclusive) on which an entry qualifies, when the policy has an end date. */
  entriesUntil?: string;
  /** What is known about that end date being moved, said with the warning. */
  untilNote?: string;
  /** What is needed to get in; visa-free when absent. */
  kind?: EntryKind;
  /** Whose passport the rule is for (ISO country code). */
  passport?: string;
  /** What a traveller should know or do, in a sentence or two. */
  note?: string;
  /** A form to file before or on arrival, and when. */
  arrivalForm?: string;
  /** Where the rule was read. */
  sourceUrl?: string;
  /** The day it was read, YYYY-MM-DD. */
  checkedOn?: string;
  /**
   * A shared area whose countries count days together, e.g. "schengen": moving between them is not a new entry,
   * and the days add up across all of them. Every member country carries the same zone and rule.
   */
  zone?: string;
  /** The area's name for people, e.g. "Schengen area". */
  zoneName?: string;
  /**
   * Days are counted over a rolling window this long ("90 days in any 180"), across entries, instead of afresh
   * for each entry.
   */
  windowDays?: number;
}

/**
 * When an activity can happen, stored as JSON on the Activity node.
 * - `on`: a single fixed date (for example a baseball game)
 * - `from`/`to`: an inclusive date window (for example a tournament)
 * - `weekdays`: recurring days, 0 = Sunday ... 6 = Saturday (Happy Valley races = [3])
 */
export type When = { on: string } | { from: string; to: string } | { weekdays: number[] };

export interface PlannedActivity {
  id: string;
  title: string;
  when?: When | null;
}

/** A ticket as the rules see it; departAt and arriveAt are local ISO 8601 with an offset. */
/** A station or airport a ticket uses: its name, the city it is in, and where that is. */
export interface RulePlace {
  name: string;
  cityName?: string | null;
  lat: number;
  lon: number;
}

export interface RuleLeg {
  id: string;
  label?: string;
  departAt?: string | null;
  arriveAt?: string | null;
  status?: string;
  /** The last day it can be cancelled for free (booked tickets). */
  freeCancelUntil?: string | null;
  /** Where the ticket starts and ends, when known: lets a check spot a ticket left behind by a reorder. */
  from?: RulePlace | null;
  to?: RulePlace | null;
}

/** The minimum a rule needs to know about one stop, in route order. */
export interface RuleStop {
  id: string;
  nights: number;
  cityName: string;
  /** Where the city is, when known. */
  lat?: number | null;
  lon?: number | null;
  countryIso: string;
  countryName: string;
  visaRule?: VisaRule | null;
  planned?: PlannedActivity[];
  /** Ticket segments into this stop; departAt and arriveAt are local ISO 8601 with an offset. */
  legs?: RuleLeg[];
  /** Hotels for this stop; booked ones record the dates they were booked for. */
  stays?: { hotelId: string; name: string; status: string; arrive?: string | null; depart?: string | null; freeCancelUntil?: string | null }[];
}

export interface ScheduledStop<S extends RuleStop = RuleStop> {
  stop: S;
  /** Arrival date, YYYY-MM-DD. */
  arrive: string;
  /** Departure date, YYYY-MM-DD (arrive + nights). */
  depart: string;
}

export interface Schedule<S extends RuleStop = RuleStop> {
  startDate: string;
  stops: ScheduledStop<S>[];
  totalNights: number;
  returnDate: string;
}

export interface CountryEntry {
  countryIso: string;
  countryName: string;
  stopIds: string[];
  cities: string[];
  arrive: string;
  depart: string;
  nights: number;
  /** Days on the ground for this entry: nights + 1. */
  days: number;
}

export type CheckLevel = "ok" | "info" | "warn" | "error";

export type CheckKind =
  | "total-nights"
  | "return-date"
  | "visa-days"
  | "visa-entries"
  | "visa-policy"
  | "event"
  | "leg-day"
  | "leg-place"
  | "stay-dates"
  | "home-day"
  | "return-window";

export interface Check {
  id: string;
  kind: CheckKind;
  level: CheckLevel;
  title: string;
  detail: string;
  stopId?: string;
  activityId?: string;
  legId?: string;
  hotelId?: string;
}

export interface VisaEntry extends CountryEntry {
  /**
   * The days that count against the limit by the end of this entry: the entry's own days, or with a rolling window,
   * every day in the country (or area) in the window ending on this entry's last day.
   */
  usedDays: number;
  overLimit: boolean;
}

export interface VisaSummary {
  countryIso: string;
  countryName: string;
  limitDays: number;
  entriesUntil?: string;
  /** The rest of the country's entry rule: what is needed, what to file, and where it was read. */
  kind: EntryKind;
  passport?: string;
  note?: string;
  arrivalForm?: string;
  sourceUrl?: string;
  checkedOn?: string;
  untilNote?: string;
  /** For an area like Schengen: its id, and the countries on the route that count towards it (ISO codes). */
  zone?: string;
  members?: string[];
  /** Days counted over a rolling window this long, across entries. */
  windowDays?: number;
  entries: VisaEntry[];
}

export interface EventCheck {
  stopId: string;
  activityId: string;
  title: string;
  fits: boolean;
  /** Human-readable description of the fixed date(s). */
  whenLabel: string;
  stopArrive: string;
  stopDepart: string;
}

export interface ChecksResult<S extends RuleStop = RuleStop> {
  schedule: Schedule<S>;
  visa: VisaSummary[];
  events: EventCheck[];
  checks: Check[];
  /** Worst level across all checks, for the badge on route cards. */
  level: CheckLevel;
}
